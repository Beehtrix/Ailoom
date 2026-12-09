// SPDX-License-Identifier: AGPL-3.0-only
import { type APIRequestContext, type APIResponse, request } from '@playwright/test';

import { applyApiSession, expect, extractLink, test } from '../fixtures';
import { mailpit } from '../mailpit';
import { BASE_URL, WIDGET_PLATFORM_MODE } from '../stack';

const API = '/api/v1';
const HOST = 'http://shop.localhost:8090';
const OWNER = { email: 'owner@acme.test', password: 'lighthouse kettle 2026' };

async function json<T>(response: APIResponse): Promise<T> {
  if (!response.ok()) {
    throw new Error(
      `${response.url()} answered ${String(response.status())}: ${await response.text()}`,
    );
  }
  return (await response.json()) as T;
}

async function authenticate(api: APIRequestContext): Promise<void> {
  const login = await api.post(`${API}/auth/login`, { data: OWNER });
  if (login.ok()) return;
  await json(
    await api.post(`${API}/auth/signup`, { data: { ...OWNER, name: 'Procedures E2E Owner' } }),
  );
  const email = await mailpit.lastEmailTo(OWNER.email, /verify/i);
  const token = new URL(extractLink(email.text, '/verify-email')).searchParams.get('token');
  if (token === null) throw new Error('the verification link has no token');
  await json(await api.post(`${API}/auth/verify-email`, { data: { token } }));
  await json(await api.post(`${API}/auth/login`, { data: OWNER }));
}

async function createWorkspaceBot(api: APIRequestContext, name: string) {
  const workspace = await json<{ id: string }>(
    await api.post(`${API}/workspaces`, { data: { name } }),
  );
  const base = `${API}/workspaces/${workspace.id}`;
  const credential = await json<{ id: string }>(
    await api.post(`${base}/credentials`, { data: { provider: 'mock', label: 'Mock' } }),
  );
  const bot = await json<{ id: string; publicKey: string }>(
    await api.post(`${base}/bots`, {
      data: {
        name: 'Procedure support',
        chatCredentialId: credential.id,
        chatModel: 'mock-chat',
        embeddingCredentialId: credential.id,
        embeddingModel: 'mock-embed',
        allowedOrigins: [HOST],
        retrievalThreshold: 0,
      },
    }),
  );
  return { workspaceId: workspace.id, base, bot };
}

test('admin saves, simulates, publishes, and enables a procedure in the browser', async ({
  page,
}) => {
  const api = await request.newContext({
    baseURL: BASE_URL,
    extraHTTPHeaders: { Origin: BASE_URL, 'X-Requested-With': 'fetch' },
  });
  try {
    await authenticate(api);
    const { workspaceId, bot } = await createWorkspaceBot(api, 'Procedure Builder E2E');
    await applyApiSession(page, api);
    await page.goto(`/w/${workspaceId}/bots/${bot.id}/procedures`);
    await expect(page.getByRole('heading', { name: 'Procedures' })).toBeVisible();

    await page.getByRole('button', { name: 'Save draft' }).click();
    await expect(page.getByRole('button', { name: 'Run simulations' })).toBeEnabled();
    await page.getByRole('button', { name: 'Run simulations' }).click();
    await expect(
      page.getByText('All synthetic scenarios passed. Publish is available.'),
    ).toBeVisible();

    await page.getByRole('button', { name: 'Publish draft' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Publish version' }).click();
    await expect(page.getByText('v1', { exact: true })).toBeVisible();
    await page.getByLabel('Enable published procedure').check();
    await page.getByLabel('Allow procedures for this bot').check();
    await expect(page.getByLabel('Enable published procedure')).toBeChecked();
    await expect(page.getByLabel('Allow procedures for this bot')).toBeChecked();

    const procedures = await json<{ id: string; enabled: boolean; publishedVersion: number }[]>(
      await api.get(`${API}/workspaces/${workspaceId}/bots/${bot.id}/procedures`),
    );
    expect(procedures).toEqual([
      expect.objectContaining({ name: 'resend_invoice', enabled: true, publishedVersion: 1 }),
    ]);
  } finally {
    await api.dispose();
  }
});

test('visitor confirms a procedure through the embedded widget', async ({ page }) => {
  const api = await request.newContext({
    baseURL: BASE_URL,
    extraHTTPHeaders: { Origin: BASE_URL, 'X-Requested-With': 'fetch' },
  });
  try {
    await authenticate(api);
    const { workspaceId, base, bot } = await createWorkspaceBot(api, 'Procedure Confirmation E2E');
    const procedure = await json<{ id: string }>(
      await api.post(`${base}/bots/${bot.id}/procedures`, {
        data: {
          name: 'confirm_request',
          description: 'Confirm a request before completing it.',
          deadlineMinutes: 30,
          triggerPhrases: ['change my request'],
          variables: [],
          knowledgeSourceIds: [],
          steps: [
            { type: 'confirm', prompt: 'Should I submit this request?' },
            { type: 'finish', message: 'Your request is confirmed.' },
          ],
          testScenarios: [
            {
              name: 'visitor confirms the request',
              identityVerified: false,
              turns: [
                { role: 'visitor', content: 'Please change my request' },
                { role: 'visitor', content: 'yes' },
              ],
              toolFixtures: [],
              actionFixtures: [],
              expected: {
                selected: true,
                status: 'completed',
                actionIds: [],
                finalMessageIncludes: 'confirmed',
              },
            },
          ],
        },
      }),
    );
    const procedures = `${base}/bots/${bot.id}/procedures`;
    const simulation = await json<{ passed: boolean }>(
      await api.post(`${procedures}/${procedure.id}/simulate`),
    );
    expect(simulation.passed).toBe(true);
    await json(await api.post(`${procedures}/${procedure.id}/publish`));
    await json(
      await api.patch(`${procedures}/${procedure.id}/enabled`, { data: { enabled: true } }),
    );
    await json(await api.patch(`${procedures}/control`, { data: { enabled: true } }));

    await page.goto(
      `${HOST}/hostile.html?key=${encodeURIComponent(bot.publicKey)}&platform=${WIDGET_PLATFORM_MODE}`,
    );
    await page.getByRole('button', { name: 'Open chat' }).click();
    await expect(page.getByRole('dialog', { name: 'Procedure support' })).toBeVisible();
    const composer = page.getByRole('textbox', { name: 'Type your message…' });
    const conversationResponse = page.waitForResponse(
      (response) =>
        response.request().method() === 'POST' &&
        response.url().includes('/api/widget/v1/conversations') &&
        !response.url().includes('/uploads'),
    );
    await composer.fill('Please change my request');
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    const conversationResponseValue = await conversationResponse;
    if (!conversationResponseValue.ok()) {
      throw new Error(
        `${conversationResponseValue.url()} answered ${String(conversationResponseValue.status())}`,
      );
    }
    const conversation = (await conversationResponseValue.json()) as { id: string };
    await expect(
      page.getByText('Should I submit this request? Please reply “yes” or “no”.'),
    ).toBeVisible();

    await composer.fill('yes');
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(page.getByText('Your request is confirmed.')).toBeVisible();
    const runs = await json<{ status: string }[]>(
      await api.get(`${API}/workspaces/${workspaceId}/procedure-runs`, {
        params: { conversationId: conversation.id },
      }),
    );
    expect(runs).toEqual([expect.objectContaining({ status: 'completed' })]);
  } finally {
    await api.dispose();
  }
});

test('agent approves a waiting action from the conversation browser view', async ({ page }) => {
  const api = await request.newContext({
    baseURL: BASE_URL,
    extraHTTPHeaders: { Origin: BASE_URL, 'X-Requested-With': 'fetch' },
  });
  try {
    await authenticate(api);
    const { workspaceId, bot } = await createWorkspaceBot(api, 'Action Approval E2E');
    const session = await json<{ token: string }>(
      await api.post('/api/widget/v1/sessions', {
        headers: { Origin: HOST },
        data: { publicKey: bot.publicKey },
      }),
    );
    const conversation = await json<{ id: string }>(
      await api.post('/api/widget/v1/conversations', {
        headers: { Origin: HOST, Authorization: `Bearer ${session.token}` },
        data: {},
      }),
    );
    await json(
      await api.post(`${API}/workspaces/${workspaceId}/conversations/${conversation.id}/takeover`),
    );

    const runId = '0193b502-331d-7b12-8af4-6322e278e3f3';
    const actionRunId = '0193b502-331d-7b12-8af4-6322e278e3f4';
    const run = {
      id: runId,
      botId: bot.id,
      procedureId: '0193b502-331d-7b12-8af4-6322e278e3f6',
      procedureName: 'update_delivery_address',
      procedureVersion: 3,
      conversationId: conversation.id,
      currentStep: 4,
      stepType: 'act',
      variables: { address: '[hidden]' },
      status: 'waiting_approval',
      verificationStatus: 'pending',
      pendingActionRunId: actionRunId,
      deadline: '2026-12-05T10:00:00.000Z',
      nextDueAt: null,
      retryCount: 0,
      retryBudget: 3,
      followUpEnabled: false,
      outcome: null,
      version: 7,
      updatedAt: '2026-12-04T10:00:00.000Z',
    };
    let approval: unknown;
    let currentRun = run;
    await page.route(
      (url) => url.pathname.endsWith(`/procedure-runs/${runId}/approval`),
      async (route) => {
        approval = route.request().postDataJSON();
        currentRun = { ...run, status: 'running', version: 8 };
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(currentRun),
        });
      },
    );
    await page.route(
      (url) =>
        url.pathname === `/api/v1/workspaces/${workspaceId}/procedure-runs` &&
        url.searchParams.get('conversationId') === conversation.id,
      async (route) => {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify([currentRun]),
        });
      },
    );

    await applyApiSession(page, api);
    await page.goto(`/w/${workspaceId}/conversations/${conversation.id}`);
    await expect(page.getByRole('heading', { name: 'Procedure progress' })).toBeVisible();
    await page.getByRole('button', { name: 'Approve change' }).click();
    await expect.poll(() => approval).toEqual({ approved: true });
    await expect(page.getByText(/Step 5 · act · running/)).toBeVisible();
  } finally {
    await api.dispose();
  }
});
