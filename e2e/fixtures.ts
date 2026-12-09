// SPDX-License-Identifier: AGPL-3.0-only
import type { APIRequestContext, Page } from '@playwright/test';
import { request, test as base } from '@playwright/test';

import { extractLink, mailpit } from './mailpit';
import { BASE_URL } from './stack';

const API = '/api/v1';
const OWNER = { email: 'owner@acme.test', password: 'lighthouse kettle 2026' };

async function json(response: Awaited<ReturnType<APIRequestContext['post']>>): Promise<void> {
  if (!response.ok()) {
    throw new Error(
      `${response.url()} answered ${String(response.status())}: ${await response.text()}`,
    );
  }
}

async function authenticateOwner(api: APIRequestContext): Promise<void> {
  const login = await api.post(`${API}/auth/login`, { data: OWNER });
  if (login.ok()) return;
  if (login.status() !== 401) {
    throw new Error(`${login.url()} answered ${String(login.status())}: ${await login.text()}`);
  }

  await json(await api.post(`${API}/auth/signup`, { data: { ...OWNER, name: 'E2E Owner' } }));
  const email = await mailpit.lastEmailTo(OWNER.email, /verify/i);
  const token = new URL(extractLink(email.text, '/verify-email')).searchParams.get('token');
  if (token === null) throw new Error('the verification link has no token');
  await json(await api.post(`${API}/auth/verify-email`, { data: { token } }));
  await json(await api.post(`${API}/auth/login`, { data: OWNER }));
}

/**
 * `stack` is the running app (started once by global-setup); `mailpit` reads its mail. Tests
 * import `test` and `expect` from here.
 */
export const test = base.extend<
  { mailpit: typeof mailpit },
  { stack: { baseURL: string }; adminApi: APIRequestContext }
>({
  stack: [
    // eslint-disable-next-line no-empty-pattern -- Playwright reads the fixture's dependencies from this pattern
    async ({}, use) => {
      await use({ baseURL: BASE_URL });
    },
    { scope: 'worker' },
  ],
  adminApi: [
    // eslint-disable-next-line no-empty-pattern -- This is a worker-scoped independent fixture.
    async ({}, use) => {
      const api = await request.newContext({
        baseURL: BASE_URL,
        extraHTTPHeaders: { Origin: BASE_URL, 'X-Requested-With': 'fetch' },
      });
      try {
        await authenticateOwner(api);
        await use(api);
      } finally {
        await api.dispose();
      }
    },
    { scope: 'worker' },
  ],
  // eslint-disable-next-line no-empty-pattern -- Playwright reads the fixture's dependencies from this pattern
  mailpit: async ({}, use) => {
    await use(mailpit);
  },
});

/** Reuse the API fixture's authenticated session in the browser without another password login. */
export async function applyApiSession(page: Page, api: APIRequestContext): Promise<void> {
  const { cookies } = await api.storageState();
  await page.context().addCookies(cookies);
}

export { expect } from '@playwright/test';
export { extractLink };
