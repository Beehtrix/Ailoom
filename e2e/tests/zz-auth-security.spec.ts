// SPDX-License-Identifier: AGPL-3.0-only
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { type APIResponse, request } from '@playwright/test';

import { applyApiSession, expect, test } from '../fixtures';
import { BASE_URL } from '../stack';

const API = '/api/v1';
const OWNER = { email: 'owner@acme.test', password: 'lighthouse kettle 2026' };
const idpCertificate = readFileSync(
  new URL('../fixtures/idp-test-certificate.pem', import.meta.url),
  'utf8',
);

async function json<T>(response: APIResponse): Promise<T> {
  if (!response.ok()) {
    throw new Error(
      `${response.url()} answered ${String(response.status())}: ${await response.text()}`,
    );
  }
  return (await response.json()) as T;
}

function decodeBase32(value: string): Buffer {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = 0;
  let buffer = 0;
  const output: number[] = [];
  for (const character of value.toUpperCase().replace(/=+$/g, '')) {
    const index = alphabet.indexOf(character);
    if (index < 0) throw new Error('The MFA setup secret is not valid Base32.');
    buffer = (buffer << 5) | index;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      output.push((buffer >> bits) & 0xff);
    }
  }
  return Buffer.from(output);
}

function totp(secret: string, at = Date.now()): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(at / 30_000)));
  const digest = createHmac('sha1', decodeBase32(secret)).update(counter).digest();
  const offset = (digest.at(-1) ?? 0) & 0x0f;
  const binary =
    (((digest[offset] ?? 0) & 0x7f) << 24) |
    ((digest[offset + 1] ?? 0) << 16) |
    ((digest[offset + 2] ?? 0) << 8) |
    (digest[offset + 3] ?? 0);
  return String(binary % 1_000_000).padStart(6, '0');
}

async function nextTotp(secret: string, previous: string): Promise<string> {
  await expect.poll(() => totp(secret), { intervals: [250], timeout: 35_000 }).not.toBe(previous);
  return totp(secret);
}

test('admin configures SAML and the browser verifies the identity-provider redirect', async ({
  page,
  adminApi,
}) => {
  const api = await request.newContext({
    baseURL: BASE_URL,
    storageState: await adminApi.storageState(),
    extraHTTPHeaders: { Origin: BASE_URL, 'X-Requested-With': 'fetch' },
  });
  try {
    const workspace = await json<{ id: string; slug: string }>(
      await api.post(`${API}/workspaces`, { data: { name: 'SAML Browser E2E' } }),
    );
    await applyApiSession(page, api);
    await page.goto(`/w/${workspace.id}/settings/enterprise-auth`);

    await page.getByLabel('SSO configuration JSON').fill(
      JSON.stringify({
        provider: 'saml',
        enabled: true,
        idpIssuer: 'https://idp.example.test/entity',
        entryPoint: 'https://idp.example.test/sso',
        idpCertificate,
        roleClaim: 'groups',
        allowedDomains: ['acme.test'],
        roleMapping: {},
        emailAttribute: 'email',
        nameAttribute: 'name',
      }),
    );
    await page.getByRole('button', { name: 'Save SSO configuration' }).click();
    await expect(page.getByText('SSO configuration saved.')).toBeVisible();

    let idpLocation = '';
    const ssoLoginUrl = `${BASE_URL}${API}/sso/${encodeURIComponent(workspace.slug)}/login`;
    await page.route(ssoLoginUrl, async (route) => {
      const response = await route.fetch({ maxRedirects: 0 });
      if (response.status() !== 302) {
        throw new Error(`Expected SAML login to redirect, received ${String(response.status())}.`);
      }
      idpLocation = response.headers()['location'] ?? '';
      if (idpLocation === '')
        throw new Error('SAML login did not return an identity-provider URL.');
      await route.fulfill({
        status: 200,
        contentType: 'text/html',
        body: '<title>Mock IdP</title>',
      });
    });
    await page.goto(ssoLoginUrl);
    const providerUrl = new URL(idpLocation);
    await expect(page).toHaveTitle('Mock IdP');
    expect(providerUrl.origin).toBe('https://idp.example.test');
    expect(providerUrl.pathname).toBe('/sso');
    expect(providerUrl.searchParams.get('SAMLRequest')).not.toBeNull();
    expect(providerUrl.searchParams.get('RelayState')).toMatch(/^[A-Za-z0-9_-]{40,}$/);
  } finally {
    await api.dispose();
  }
});

test('account enables MFA, completes an MFA login, and disables MFA', async ({
  page,
  adminApi,
}) => {
  const api = await request.newContext({
    baseURL: BASE_URL,
    storageState: await adminApi.storageState(),
    extraHTTPHeaders: { Origin: BASE_URL, 'X-Requested-With': 'fetch' },
  });
  try {
    await applyApiSession(page, api);
    await page.goto('/account');
    await expect(page.getByRole('heading', { name: 'Multi-factor authentication' })).toBeVisible();
    const mfaSection = page
      .locator('section')
      .filter({ has: page.getByRole('heading', { name: 'Multi-factor authentication' }) });
    await mfaSection.getByLabel('Current password').fill(OWNER.password);
    await page.getByRole('button', { name: 'Set up authenticator' }).click();
    const secret = (await page.locator('section code').first().textContent())?.trim();
    if (secret === undefined || secret === '')
      throw new Error('MFA setup did not show its secret.');
    const setupCode = totp(secret);
    await page.getByLabel('Authenticator code').fill(setupCode);
    await page.getByRole('button', { name: 'Verify and enable' }).click();
    await expect(
      page.getByRole('heading', { name: 'Save these recovery codes now' }),
    ).toBeVisible();
    await page.getByRole('button', { name: 'Continue' }).click();

    await page.context().clearCookies();
    const loginCode = await nextTotp(secret, setupCode);
    await page.goto('/login');
    await page.getByLabel('Email').fill(OWNER.email);
    await page.getByLabel('Password', { exact: true }).fill(OWNER.password);
    await page.getByRole('button', { name: 'Log in' }).click();
    await page.getByLabel('Authenticator code').fill(loginCode);
    await page.getByRole('button', { name: 'Log in' }).click();
    await expect(page).toHaveURL(/\/w\//);

    await page.goto('/account');
    await mfaSection.getByLabel('Current password').fill(OWNER.password);
    await mfaSection.getByLabel('Authenticator code').fill(await nextTotp(secret, loginCode));
    await mfaSection.getByRole('button', { name: 'Disable MFA' }).click();
    await expect(page).toHaveURL(/\/login/);
    await json(await api.post(`${API}/auth/login`, { data: OWNER }));
  } finally {
    await api.dispose();
  }
});
