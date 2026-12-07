// SPDX-License-Identifier: AGPL-3.0-only
import { randomBytes } from 'node:crypto';

import { beforeEach, describe, expect, it, vi } from 'vitest';

const safeFetchMock = vi.hoisted(() => vi.fn());
vi.mock('../../../common/safe-fetch/safe-fetch', () => ({ safeFetch: safeFetchMock }));

import { FixedClock } from '../../../common/clock';
import { SecretBox } from '../../../common/crypto';
import { WebhooksService } from './webhooks.service';

const WORKSPACE_ID = '0190b000-0000-7000-8000-000000000043' as never;
const WEBHOOK_ID = '0190b000-0000-7000-8000-000000000044';
const DELIVERY_ID = '0190b000-0000-7000-8000-000000000045';
const NOW = new Date('2026-01-01T00:00:00Z');

function webhook(
  status: 'active' | 'paused' = 'active',
  destination: 'signed' | 'slack' = 'signed',
  secretValue = 'whsec_original',
) {
  return {
    id: WEBHOOK_ID,
    workspaceId: WORKSPACE_ID,
    url:
      destination === 'slack'
        ? 'https://hooks.slack.com/services/[hidden]'
        : 'https://hooks.example.test/ailoom',
    destination,
    events: destination === 'slack' ? ['handoff.requested'] : ['message.created'],
    status,
    secretValue,
    lastError: null,
    createdAt: NOW,
    updatedAt: NOW,
  };
}

function makeService(inputRow = webhook()) {
  const { secretValue, ...baseRow } = inputRow;
  const secrets = new SecretBox([{ version: 1, key: randomBytes(32) }]);
  const sealed = secrets.seal(secretValue);
  const row = {
    ...baseRow,
    secretCiphertext: sealed.ciphertext,
    secretIv: sealed.iv,
    secretTag: sealed.tag,
    keyVersion: sealed.keyVersion,
  };
  const webhooks = {
    listForWorkspace: vi.fn().mockResolvedValue([row]),
    insertWebhook: vi
      .fn()
      .mockImplementation((_ws: unknown, data: object) => Promise.resolve({ ...row, ...data })),
    getById: vi.fn().mockResolvedValue(row),
    updateById: vi
      .fn()
      .mockImplementation((_ws: unknown, _id: string, patch: object) =>
        Promise.resolve({ ...row, ...patch, updatedAt: NOW }),
      ),
    deleteById: vi.fn().mockResolvedValue(undefined),
  };
  const deliveries = {
    getById: vi.fn().mockResolvedValue({
      id: DELIVERY_ID,
      workspaceId: WORKSPACE_ID,
      webhookId: WEBHOOK_ID,
      eventId: '0190b000-0000-7000-8000-000000000046',
      eventType: 'message.created',
      status: 'pending',
      attemptCount: 0,
      statusCode: null,
      durationMs: null,
      lastError: null,
      nextAttemptAt: null,
      deliveredAt: null,
      createdAt: NOW,
      updatedAt: NOW,
    }),
    updateById: vi.fn().mockResolvedValue(undefined),
    listForWebhook: vi.fn().mockResolvedValue([]),
  };
  const dataSource = {
    transaction: vi.fn(async (callback: (manager: unknown) => Promise<unknown>) => callback({})),
  };
  const audit = { record: vi.fn().mockResolvedValue(undefined) };
  const jobs = { enqueue: vi.fn().mockResolvedValue('job') };
  const outbox = {
    getById: vi.fn().mockResolvedValue({
      id: '0190b000-0000-7000-8000-000000000046',
      workspaceId: WORKSPACE_ID,
      type: 'handoff.requested',
      aggregateId: '0190b000-0000-7000-8000-000000000047',
      occurredAt: NOW,
      data: { conversationId: '0190b000-0000-7000-8000-000000000047', reason: 'visitor_request' },
    }),
  };
  const service = new WebhooksService(
    dataSource as never,
    webhooks as never,
    deliveries as never,
    outbox as never,
    jobs as never,
    secrets,
    new FixedClock(NOW),
    audit,
    {
      crawl: { userAgent: 'test' },
      publicUrl: new URL('https://support.example.com'),
    } as never,
  );
  return { service, webhooks, deliveries, audit, outbox, secrets, row };
}

describe('WebhooksService', () => {
  beforeEach(() => {
    safeFetchMock.mockReset();
    safeFetchMock.mockResolvedValue(new Response(null, { status: 200 }));
  });

  it('returns a secret only when creating the webhook and stores encrypted material', async () => {
    const { service, webhooks, audit } = makeService();
    const created = await service.create(WORKSPACE_ID, '0190b000-0000-7000-8000-000000000047', {
      url: 'https://hooks.example.test/ailoom',
      events: ['message.created'],
    });

    expect(created.secret).toMatch(/^whsec_/);
    expect(created.webhook).not.toHaveProperty('secretCiphertext');
    expect(webhooks.insertWebhook).toHaveBeenCalledTimes(1);
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'webhook.created' }),
      expect.anything(),
    );
  });

  it('stores Slack URLs encrypted and never returns them in API or audit data', async () => {
    const { service, webhooks, audit, secrets } = makeService();
    const created = await service.create(WORKSPACE_ID, '0190b000-0000-7000-8000-000000000047', {
      destination: 'slack',
      url: 'https://hooks.slack.com/services/T01234567/B01234567/secret-token',
      events: ['handoff.requested'],
    });
    const stored = webhooks.insertWebhook.mock.calls[0]?.[1] as {
      url: string;
      secretCiphertext: Buffer;
      secretIv: Buffer;
      secretTag: Buffer;
      keyVersion: number;
    };

    expect(created.secret).toBeUndefined();
    expect(created.webhook).toMatchObject({
      destination: 'slack',
      url: 'https://hooks.slack.com/services/[hidden]',
    });
    expect(JSON.stringify(created)).not.toContain('secret-token');
    expect(stored.url).not.toContain('secret-token');
    expect(
      secrets.open({
        ciphertext: stored.secretCiphertext,
        iv: stored.secretIv,
        tag: stored.secretTag,
        keyVersion: stored.keyVersion,
      }),
    ).toBe('https://hooks.slack.com/services/T01234567/B01234567/secret-token');
    expect(JSON.stringify(audit.record.mock.calls)).not.toContain('secret-token');
  });

  it('sends Slack handoffs as text payloads without signed-webhook headers', async () => {
    const slackUrl = 'https://hooks.slack.com/services/T01234567/B01234567/secret-token';
    const { service } = makeService(webhook('active', 'slack', slackUrl));

    await service.deliver(WORKSPACE_ID, WEBHOOK_ID, DELIVERY_ID);

    expect(safeFetchMock).toHaveBeenCalledOnce();
    const [target, request] = safeFetchMock.mock.calls[0] as [string, RequestInit];
    expect(target).toBe(slackUrl);
    expect(request.headers).toEqual({ 'content-type': 'application/json' });
    expect(JSON.parse(request.body as string)).toEqual({
      text: [
        'New AiLoom handoff requested',
        'Reason: Visitor requested a person',
        'Open conversation: https://support.example.com/w/0190b000-0000-7000-8000-000000000043/conversations/0190b000-0000-7000-8000-000000000047',
      ].join('\n'),
    });
  });

  it('sends a Slack test payload without exposing the URL', async () => {
    const slackUrl = 'https://hooks.slack.com/services/T01234567/B01234567/secret-token';
    const { service } = makeService(webhook('active', 'slack', slackUrl));

    await expect(service.test(WORKSPACE_ID, WEBHOOK_ID)).resolves.toEqual({
      ok: true,
      statusCode: 200,
    });

    expect(safeFetchMock).toHaveBeenCalledWith(
      slackUrl,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          text: 'AiLoom webhook test succeeded. Handoff alerts are connected.',
        }),
      },
      expect.objectContaining({ allowedPorts: [80, 443], maxRedirects: 0 }),
    );
  });

  it('marks deliveries skipped while a webhook is paused', async () => {
    const row = webhook('paused');
    const { service, deliveries } = makeService(row);

    await service.deliver(WORKSPACE_ID, WEBHOOK_ID, DELIVERY_ID);

    expect(deliveries.updateById).toHaveBeenCalledWith(
      WORKSPACE_ID,
      DELIVERY_ID,
      expect.objectContaining({ status: 'skipped', lastError: 'webhook_paused' }),
    );
  });
});
