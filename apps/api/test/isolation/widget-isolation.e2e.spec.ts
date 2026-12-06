// SPDX-License-Identifier: AGPL-3.0-only
import type { Test } from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createTestApp, type TestApp } from '../helpers/app';
import { resetDatabase } from '../helpers/db';
import {
  authed,
  type AuthedClient,
  createUser,
  createWorkspace,
  loginAs,
} from '../helpers/factories';
import { listRoutes, type Route } from './route-inventory';

interface WidgetClient {
  owner: AuthedClient;
  workspaceId: string;
  botId: string;
  publicKey: string;
  origin: string;
}

interface Session {
  token: string;
  contactId: string;
}

interface Conversation {
  id: string;
}

/** Routes that start a visitor or read the public config: they take no resource id. */
const EXEMPT = new Set([
  'POST /api/widget/v1/sessions',
  'GET /api/widget/v1/config',
  'GET /api/widget/v1/challenge',
]);

const BODIES: Record<string, unknown> = {
  'POST /api/widget/v1/conversations/:conversationId/messages': { content: 'Hello?' },
  'POST /api/widget/v1/conversations/:conversationId/handoff': {},
  'POST /api/widget/v1/messages/:messageId/feedback': { rating: -1 },
  'POST /api/widget/v1/conversations/:conversationId/rating': { score: 1 },
  'POST /api/widget/v1/action-runs/:runId/confirm': {},
};

function paramNames(path: string): string[] {
  return [...path.matchAll(/:([A-Za-z_]\w*)/g)].flatMap((m) => (m[1] === undefined ? [] : [m[1]]));
}

function call(t: TestApp, route: Route, ids: Record<string, string>, token: string): Test {
  const path = route.path.replace(/:([A-Za-z_]\w*)/g, (_, name: string) => {
    const value = ids[name];
    if (value === undefined) throw new Error(`no value for :${name} in ${route.path}`);
    return value;
  });
  let request: Test;
  switch (route.method) {
    case 'GET':
      request = t.http.get(path);
      break;
    case 'POST':
      request = t.http.post(path);
      break;
    case 'PATCH':
      request = t.http.patch(path);
      break;
    case 'PUT':
      request = t.http.put(path);
      break;
    case 'DELETE':
      request = t.http.delete(path);
      break;
    default:
      throw new Error(`unsupported method ${route.method}`);
  }
  request.set('Origin', 'https://a.test').set('Authorization', `Bearer ${token}`);
  const body = BODIES[`${route.method} ${route.path}`];
  if (body !== undefined && route.method !== 'GET' && route.method !== 'DELETE') {
    request.send(body as object);
  }
  return request;
}

let t: TestApp;
let a: WidgetClient;
let b: WidgetClient;
let contactX: Session;
let contactY: Session;
let conversationY: Conversation;
let messageYId: string;
let uploadYId: string;
let conversationB: Conversation;
let actionRunYId: string;
let actionRunBId: string;
let allConversationRoutes: Route[];

async function buildClient(email: string, name: string, origin: string): Promise<WidgetClient> {
  const { user, password } = await createUser({ ds: t.ds }, { email });
  const workspaceId = (await createWorkspace(t, user, name)).id;
  const owner = authed(t, await loginAs(t, user, password));

  // The factory inserts the workspace directly, so `workspace.created` never fired.
  await t.ds.query(
    `INSERT INTO provider_credentials (workspace_id, provider, label)
     VALUES ($1, 'local', 'Built-in (local)')`,
    [workspaceId],
  );
  const chat = await owner
    .post(`/api/v1/workspaces/${workspaceId}/credentials`)
    .send({ provider: 'mock', label: 'Chat' });
  const embedding = await owner
    .post(`/api/v1/workspaces/${workspaceId}/credentials`)
    .send({ provider: 'mock', label: 'Embedding' });
  if (chat.status !== 201 || embedding.status !== 201) {
    throw new Error('credential create failed');
  }

  const bot = await owner.post(`/api/v1/workspaces/${workspaceId}/bots`).send({
    name: 'Help',
    chatCredentialId: (chat.body as { id: string }).id,
    chatModel: 'mock-chat',
    embeddingCredentialId: (embedding.body as { id: string }).id,
    embeddingModel: 'mock-embed',
    allowedOrigins: [origin],
  });
  if (bot.status !== 201) throw new Error(`bot create failed with ${String(bot.status)}`);
  const body = bot.body as { id: string; publicKey: string };
  return { owner, workspaceId, botId: body.id, publicKey: body.publicKey, origin };
}

async function session(client: WidgetClient, token?: string): Promise<Session> {
  const res = await t.http
    .post('/api/widget/v1/sessions')
    .set('Origin', client.origin)
    .send({ publicKey: client.publicKey, ...(token === undefined ? {} : { token }) });
  if (res.status !== 201) throw new Error(`session failed with ${String(res.status)}`);
  return res.body as Session;
}

async function conversation(client: WidgetClient, token: string): Promise<Conversation> {
  const res = await t.http
    .post('/api/widget/v1/conversations')
    .set('Origin', client.origin)
    .set('Authorization', `Bearer ${token}`)
    .send({});
  if (res.status !== 201) throw new Error(`conversation failed with ${String(res.status)}`);
  return res.body as Conversation;
}

async function actionRun(
  client: WidgetClient,
  visitor: Session,
  conversationId: string,
): Promise<string> {
  const definition = {
    name: 'isolation_action',
    description: 'An action used to verify visitor isolation.',
    enabled: false,
    endpoint: 'https://api.example.test/actions/update',
    method: 'PATCH',
    authHeaderName: null,
    inputs: [
      {
        name: 'recordId',
        description: 'Record identifier.',
        type: 'string',
        required: true,
        maxLength: 80,
      },
    ],
    query: [
      { source: 'input', parameter: 'record_id', input: 'recordId' },
      { source: 'identity', parameter: 'customer_id', field: 'externalId' },
    ],
    body: [],
    resourceOwner: { path: 'record.customer_id', identityField: 'externalId' },
    precondition: {
      endpoint: 'https://api.example.test/actions/eligibility',
      query: [{ source: 'input', parameter: 'record_id', input: 'recordId' }],
      resourceOwner: { path: 'record.customer_id', identityField: 'externalId' },
      eligiblePath: 'record.status',
      eligibleValue: 'eligible',
    },
    verification: {
      endpoint: 'https://api.example.test/actions/status',
      query: [{ source: 'input', parameter: 'record_id', input: 'recordId' }],
      resourceOwner: { path: 'record.customer_id', identityField: 'externalId' },
      statusPath: 'record.status',
      succeededValues: ['updated'],
      notAppliedValues: ['eligible'],
      receiptFields: [],
    },
    riskTier: 'low',
    requiresCustomerConfirmation: true,
    requiresAgentApproval: false,
    callsPerHour: 5,
    valueInput: null,
    maxValue: null,
    timeoutMs: 5_000,
  };
  const actionRows = await t.ds.query<{ id: string }[]>(
    `INSERT INTO bot_actions (workspace_id, bot_id, name, definition, version)
     VALUES ($1, $2, $3, $4::jsonb, 1) RETURNING id`,
    [client.workspaceId, client.botId, definition.name, JSON.stringify(definition)],
  );
  const actionId = actionRows[0]?.id;
  if (actionId === undefined) throw new Error('action insert failed');
  await t.ds.query(
    `INSERT INTO bot_action_versions (workspace_id, bot_id, action_id, version, definition)
     VALUES ($1, $2, $3, 1, $4::jsonb)`,
    [client.workspaceId, client.botId, actionId, JSON.stringify(definition)],
  );
  const runs = await t.ds.query<{ id: string }[]>(
    `INSERT INTO bot_action_runs
       (workspace_id, bot_id, action_id, action_version, conversation_id, contact_id,
        idempotency_key, request_hash, payload_ciphertext, payload_iv, payload_tag,
        payload_key_version, status, confirmation_expires_at)
     VALUES ($1, $2, $3, 1, $4, $5, $6, 'isolation-hash', $7, $8, $9, 1,
             'pending_confirmation', now() + interval '15 minutes')
     RETURNING id`,
    [
      client.workspaceId,
      client.botId,
      actionId,
      conversationId,
      visitor.contactId,
      `isolation-${client.botId}-${visitor.contactId}`,
      Buffer.from('sealed-test-payload'),
      Buffer.alloc(12),
      Buffer.alloc(16),
    ],
  );
  const runId = runs[0]?.id;
  if (runId === undefined) throw new Error('action run insert failed');
  return runId;
}

beforeAll(async () => {
  t = await createTestApp();
  await resetDatabase(t.ds);

  a = await buildClient('owner-a@example.com', 'A', 'https://a.test');
  b = await buildClient('owner-b@example.com', 'B', 'https://b.test');

  contactX = await session(a);
  contactY = await session(a);
  conversationY = await conversation(a, contactY.token);
  const contactB = await session(b);
  conversationB = await conversation(b, contactB.token);
  actionRunYId = await actionRun(a, contactY, conversationY.id);
  actionRunBId = await actionRun(b, contactB, conversationB.id);
  if (contactX.contactId === contactY.contactId) throw new Error('sessions shared a contact');

  const rows = await t.ds.query<{ id: string }[]>(
    `INSERT INTO messages (workspace_id, conversation_id, role, content, status)
     VALUES ($1, $2, 'ai', 'An answer for contact Y', 'complete') RETURNING id`,
    [a.workspaceId, conversationY.id],
  );
  const id = rows[0]?.id;
  if (id === undefined) throw new Error('message insert returned no id');
  messageYId = id;

  const files = await t.ds.query<{ id: string }[]>(
    `INSERT INTO files (workspace_id, storage_key, filename, mime_type, size_bytes, sha256)
     VALUES ($1, $2, 'isolation.txt', 'text/plain', 1, $3) RETURNING id`,
    [a.workspaceId, `${a.workspaceId}/widget-isolation-${String(Date.now())}`, 'b'.repeat(64)],
  );
  const uploadId = files[0]?.id;
  if (uploadId === undefined) throw new Error('widget upload insert returned no id');
  await t.ds.query(
    `INSERT INTO customer_uploads
       (file_id, workspace_id, bot_id, contact_id, conversation_id,
        sensitive_consent, scanned_at, expires_at)
     VALUES ($1, $2, $3, $4, $5, true, now(), now() + interval '1 day')`,
    [uploadId, a.workspaceId, a.botId, contactY.contactId, conversationY.id],
  );
  uploadYId = uploadId;

  allConversationRoutes = listRoutes(t.app)
    .filter((route) => route.path.startsWith('/api/widget/v1'))
    .filter((route) => paramNames(route.path).length > 0)
    .filter((route) => !EXEMPT.has(`${route.method} ${route.path}`));
});

afterAll(async () => {
  await t.close();
});

describe('widget isolation', () => {
  it('covers every widget route that takes a resource id', () => {
    expect(allConversationRoutes.length).toBeGreaterThan(0);
    const uncovered = allConversationRoutes.flatMap((route) =>
      paramNames(route.path)
        .filter(
          (param) =>
            param !== 'conversationId' &&
            param !== 'messageId' &&
            param !== 'runId' &&
            param !== 'uploadId',
        )
        .map((param) => `${route.method} ${route.path} (:${param})`),
    );
    expect(uncovered).toEqual([]);
  });

  it("answers 404 to a token from bot A for bot B's conversation on every route", async () => {
    const leaks: string[] = [];
    for (const route of allConversationRoutes) {
      const res = await call(
        t,
        route,
        {
          conversationId: conversationB.id,
          messageId: messageYId,
          runId: actionRunBId,
          uploadId: uploadYId,
        },
        contactX.token,
      );
      if (res.status !== 404) leaks.push(`${route.method} ${route.path} → ${String(res.status)}`);
    }
    expect(leaks).toEqual([]);
  });

  it("answers 404 to contact X for contact Y's conversation of the same bot", async () => {
    const leaks: string[] = [];
    for (const route of allConversationRoutes) {
      const res = await call(
        t,
        route,
        {
          conversationId: conversationY.id,
          messageId: messageYId,
          runId: actionRunYId,
          uploadId: uploadYId,
        },
        contactX.token,
      );
      if (res.status !== 404) leaks.push(`${route.method} ${route.path} → ${String(res.status)}`);
    }
    expect(leaks).toEqual([]);
  });

  it("answers 404 for feedback on another contact's message", async () => {
    const res = await t.http
      .post(`/api/widget/v1/messages/${messageYId}/feedback`)
      .set('Origin', a.origin)
      .set('Authorization', `Bearer ${contactX.token}`)
      .send({ rating: -1 });

    expect(res.status).toBe(404);
    const rows = await t.ds.query<{ feedback: number | null }[]>(
      'SELECT feedback FROM messages WHERE id = $1',
      [messageYId],
    );
    expect(rows[0]?.feedback).toBeNull();
  });

  it('leaves the owner able to use their own conversation', async () => {
    const res = await t.http
      .post(`/api/widget/v1/conversations/${conversationY.id}/handoff`)
      .set('Origin', a.origin)
      .set('Authorization', `Bearer ${contactY.token}`)
      .send({});

    expect(res.status).toBe(200);
  });

  it('answers 403 from an origin its bot does not allow', async () => {
    const res = await t.http
      .get('/api/widget/v1/conversations/current')
      .set('Origin', 'https://evil.test')
      .set('Authorization', `Bearer ${contactX.token}`);

    expect(res.status).toBe(403);
    expect((res.body as { error: { code: string } }).error.code).toBe('origin_not_allowed');
  });
});
