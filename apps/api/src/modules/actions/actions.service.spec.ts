// SPDX-License-Identifier: AGPL-3.0-only
/* eslint-disable @typescript-eslint/require-await, @typescript-eslint/unbound-method -- Fake async ports and direct spy assertions mirror the injected service contracts. */
import { describe, expect, it, vi } from 'vitest';

import { createBotActionSchema, type BotActionConfig } from '@app/shared';

import { SecretBox } from '../../common/crypto';
import type { AuditWriter } from '../../common/ports/audit';
import { asUserId, asWorkspaceId } from '../../db/ids';
import type { ActionGateway } from './action-gateway';
import type { ActionsRepository, BotActionRow } from './actions.repository';
import { ActionsService } from './actions.service';

const workspaceId = asWorkspaceId('11111111-1111-4111-8111-111111111111');
const botId = '22222222-2222-4222-8222-222222222222';
const actionId = '33333333-3333-4333-8333-333333333333';
const actor = asUserId('44444444-4444-4444-8444-444444444444');

function config(extra: Partial<BotActionConfig> = {}) {
  return createBotActionSchema.parse({
    name: 'change_order_address',
    description: 'Change a delivery address on an eligible order.',
    enabled: false,
    endpoint: 'https://api.example.com/orders/address',
    method: 'PATCH',
    authHeaderName: null,
    inputs: [
      {
        name: 'orderId',
        description: 'Order id.',
        type: 'string',
        required: true,
        maxLength: 80,
      },
      {
        name: 'address',
        description: 'New address.',
        type: 'string',
        required: true,
        maxLength: 300,
      },
    ],
    query: [{ source: 'identity', parameter: 'customer_id', field: 'externalId' }],
    body: [{ path: 'shipping.address', binding: { source: 'input', input: 'address' } }],
    resourceOwner: { path: 'order.customer_id', identityField: 'externalId' },
    precondition: {
      endpoint: 'https://api.example.com/orders/eligibility',
      query: [{ source: 'input', parameter: 'order_id', input: 'orderId' }],
      resourceOwner: { path: 'order.customer_id', identityField: 'externalId' },
      eligiblePath: 'order.status',
      eligibleValue: 'unfulfilled',
    },
    verification: {
      endpoint: 'https://api.example.com/orders/status',
      query: [{ source: 'input', parameter: 'order_id', input: 'orderId' }],
      resourceOwner: { path: 'order.customer_id', identityField: 'externalId' },
      statusPath: 'order.status',
      succeededValues: ['updated'],
      notAppliedValues: ['unfulfilled'],
      receiptFields: [{ path: 'order.reference', name: 'reference' }],
    },
    riskTier: 'low',
    requiresCustomerConfirmation: true,
    requiresAgentApproval: false,
    callsPerHour: 3,
    valueInput: null,
    maxValue: null,
    timeoutMs: 1_000,
    ...extra,
  });
}

function row(definition: BotActionConfig = config()): BotActionRow {
  return {
    id: actionId,
    workspace_id: workspaceId,
    bot_id: botId,
    name: definition.name,
    definition,
    version: 1,
    enabled: false,
    tested_definition_hash: null,
    tested_at: null,
    archived_at: null,
    created_at: new Date('2026-12-01T00:00:00.000Z'),
    updated_at: new Date('2026-12-01T00:00:00.000Z'),
  };
}

function harness(definition: BotActionConfig = config()) {
  const saved = row(definition);
  const box = new SecretBox([{ version: 1, key: Buffer.alloc(32, 3) }]);
  const repo = {
    transaction: vi.fn(async (work: (manager: unknown) => Promise<unknown>) =>
      work({ query: vi.fn() }),
    ),
    insertAction: vi.fn(async () => saved),
    insertVersion: vi.fn(async () => undefined),
    insertAuthSecret: vi.fn(async () => undefined),
    listForBot: vi.fn(async () => [saved]),
    findById: vi.fn(async () => saved),
    getAuthSecret: vi.fn(async () =>
      definition.authHeaderName === null
        ? null
        : {
            headerName: definition.authHeaderName,
            ...box.seal('stored-secret'),
          },
    ),
    setTested: vi.fn(async () => undefined),
  } as unknown as ActionsRepository;
  const gateway: ActionGateway = {
    read: vi.fn(async (url: URL) => ({
      status: 200,
      ok: true,
      body: url.pathname.endsWith('eligibility')
        ? { order: { customer_id: 'sandbox-customer', status: 'unfulfilled' } }
        : { order: { customer_id: 'sandbox-customer', status: 'unfulfilled' } },
    })),
    write: vi.fn(async () => 200),
  };
  const bots = { get: vi.fn(async () => ({ id: botId })) };
  const audit = { record: vi.fn<AuditWriter['record']>(async () => undefined) };
  const service = new ActionsService(bots as never, repo, box, audit, gateway);
  return { service, repo, gateway, audit, saved, box };
}

describe('controlled action administration', () => {
  it('stores credentials encrypted and never returns the token', async () => {
    const h = harness(config({ authHeaderName: 'Authorization' }));
    const result = await h.service.create(
      workspaceId,
      botId,
      { ...config({ authHeaderName: 'Authorization' }), authToken: 'sandbox-secret' },
      actor,
    );

    expect(result.hasAuth).toBe(true);
    expect(result).not.toHaveProperty('authToken');
    expect(h.repo.insertAuthSecret).toHaveBeenCalledTimes(1);
    const inserted = vi.mocked(h.repo.insertAuthSecret).mock.calls[0]?.[1];
    expect(inserted?.sealed.ciphertext.toString('utf8')).not.toContain('sandbox-secret');
    const auditEvent = vi.mocked(h.audit.record).mock.calls[0]?.[0];
    expect(auditEvent?.action).toBe('bot.action_created');
    expect(auditEvent?.metadata).not.toHaveProperty('authToken');
  });

  it('refuses to create an action enabled before its read checks pass', async () => {
    const h = harness();
    await expect(
      h.service.create(workspaceId, botId, { ...config({ enabled: true }) }, actor),
    ).rejects.toMatchObject({ code: 'validation_failed' });
    expect(h.repo.insertAction).not.toHaveBeenCalled();
  });

  it('tests only eligibility and read-back endpoints and records the tested version', async () => {
    const h = harness();
    const result = await h.service.test(
      workspaceId,
      botId,
      actionId,
      {
        arguments: { orderId: 'sandbox-order', address: '12 River Road' },
        identity: { externalId: 'sandbox-customer', email: null },
      },
      actor,
    );

    expect(result.ok).toBe(true);
    expect(h.gateway.read).toHaveBeenCalledTimes(2);
    expect(h.gateway.write).not.toHaveBeenCalled();
    expect(h.repo.setTested).toHaveBeenCalledTimes(1);
  });

  it('fails closed when a configured connector credential is missing', async () => {
    const h = harness(config({ authHeaderName: 'Authorization' }));
    vi.mocked(h.repo.getAuthSecret).mockResolvedValue(null);

    await expect(
      h.service.test(
        workspaceId,
        botId,
        actionId,
        {
          arguments: { orderId: 'sandbox-order', address: '12 River Road' },
          identity: { externalId: 'sandbox-customer', email: null },
        },
        actor,
      ),
    ).rejects.toMatchObject({ code: 'internal_error' });
    expect(h.gateway.read).not.toHaveBeenCalled();
  });

  it('unwraps PostgreSQL UPDATE RETURNING rows when editing an action', async () => {
    const initial = row(config());
    const updatedConfig = { ...config({ description: 'Updated delivery address action.' }) };
    const updatedRow = {
      ...initial,
      name: updatedConfig.name,
      definition: updatedConfig,
      version: 2,
      updated_at: new Date('2026-12-02T00:00:00.000Z'),
    };
    const manager = {
      query: vi.fn(async (sql: string) => {
        if (sql.startsWith('SELECT')) return [initial];
        if (sql.startsWith('UPDATE')) return [[updatedRow], 1];
        return [];
      }),
    };
    const h = harness(config());
    vi.mocked(h.repo.findById).mockResolvedValue(initial);
    vi.mocked(h.repo.transaction).mockImplementation(async (work) => work(manager as never));

    const result = await h.service.update(
      workspaceId,
      botId,
      actionId,
      { description: 'Updated delivery address action.' },
      actor,
    );

    expect(result.version).toBe(2);
    expect(result.description).toBe('Updated delivery address action.');
    expect(result.enabled).toBe(false);
    expect(h.repo.insertVersion).toHaveBeenCalledWith(
      manager,
      expect.objectContaining({ version: 2 }),
    );
  });
});
