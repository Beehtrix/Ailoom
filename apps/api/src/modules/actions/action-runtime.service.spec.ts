// SPDX-License-Identifier: AGPL-3.0-only
/* eslint-disable @typescript-eslint/require-await, @typescript-eslint/unbound-method -- Fake async ports and direct spy assertions mirror the injected service contracts. */
import { describe, expect, it, vi } from 'vitest';

import { createBotActionSchema } from '@app/shared';

import { SecretBox } from '../../common/crypto';
import { asUserId, asWorkspaceId } from '../../db/ids';
import type { ActionGateway } from './action-gateway';
import { ActionRuntimeService } from './action-runtime.service';
import type {
  ActionReceiptRow,
  ActionRunRow,
  ActionsRepository,
  BotActionRow,
} from './actions.repository';
import { actionDefinitionHash } from './actions.service';

const workspaceId = asWorkspaceId('11111111-1111-4111-8111-111111111111');
const botId = '22222222-2222-4222-8222-222222222222';
const actionId = '33333333-3333-4333-8333-333333333333';
const contactId = '44444444-4444-4444-8444-444444444444';
const conversationId = '55555555-5555-4555-8555-555555555555';
const identity = { externalId: 'customer-7', email: 'customer@example.com' };

const config = createBotActionSchema.parse({
  name: 'change_order_address',
  description: 'Change the shipping address for an eligible order.',
  enabled: true,
  endpoint: 'https://api.example.com/orders/apply',
  method: 'PATCH',
  authHeaderName: null,
  inputs: [
    {
      name: 'orderId',
      description: 'Order identifier.',
      type: 'string',
      required: true,
      maxLength: 80,
    },
    {
      name: 'address',
      description: 'New delivery address.',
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
    succeededValues: ['address_updated'],
    notAppliedValues: ['unfulfilled'],
    receiptFields: [{ path: 'order.reference', name: 'reference' }],
  },
  riskTier: 'low',
  requiresCustomerConfirmation: false,
  requiresAgentApproval: false,
  callsPerHour: 5,
  valueInput: null,
  maxValue: null,
  timeoutMs: 1_000,
});

function actionRow(definition: typeof config = config): BotActionRow {
  return {
    id: actionId,
    workspace_id: workspaceId,
    bot_id: botId,
    name: definition.name,
    definition,
    version: 1,
    enabled: true,
    tested_definition_hash: actionDefinitionHash(definition),
    tested_at: new Date('2026-12-01T00:00:00.000Z'),
    archived_at: null,
    created_at: new Date('2026-12-01T00:00:00.000Z'),
    updated_at: new Date('2026-12-01T00:00:00.000Z'),
  };
}

function actionRun(
  box: SecretBox,
  status: string,
  payload: { arguments: Record<string, unknown>; identity: typeof identity },
): ActionRunRow {
  const sealed = box.seal(JSON.stringify(payload));
  return {
    id: '66666666-6666-4666-8666-666666666666',
    workspace_id: workspaceId,
    bot_id: botId,
    action_id: actionId,
    action_version: 1,
    conversation_id: conversationId,
    contact_id: contactId,
    idempotency_key: 'task-1',
    request_hash: 'request-hash',
    status,
    created_at: new Date('2026-12-01T00:00:00.000Z'),
    updated_at: new Date('2026-12-01T00:00:00.000Z'),
    payload_ciphertext: sealed.ciphertext,
    payload_iv: sealed.iv,
    payload_tag: sealed.tag,
    payload_key_version: sealed.keyVersion,
    confirmation_expires_at: null,
    approval_expires_at: null,
  };
}

function serviceHarness(
  options: {
    verified?: boolean;
    readbackStatus?: string;
    actionsEnabled?: boolean;
    runStatus?: string;
    actionConfig?: typeof config;
  } = {},
) {
  const box = new SecretBox([{ version: 1, key: Buffer.alloc(32, 7) }]);
  const actionDefinition = options.actionConfig ?? config;
  const row = actionRow(actionDefinition);
  let run = actionRun(box, options.runStatus ?? 'ready', {
    arguments: { orderId: 'order-1', address: '12 River Road' },
    identity,
  });
  let receipt: ActionReceiptRow | null = null;
  let storedByKey: ActionRunRow | null = null;
  const repo = {
    findById: vi.fn(async () => row),
    getControl: vi.fn(async () => ({
      enabled: options.actionsEnabled ?? true,
      updated_at: new Date(),
    })),
    conversationMatches: vi.fn(async () => true),
    findByIdempotencyKey: vi.fn(async () => storedByKey),
    createRun: vi.fn(async (_workspace: unknown, values: Record<string, unknown>) => {
      const payload = values['payload'] as ReturnType<SecretBox['seal']>;
      run = {
        ...run,
        id: values['id'] as string,
        action_version: values['actionVersion'] as number,
        idempotency_key: values['idempotencyKey'] as string,
        request_hash: values['requestHash'] as string,
        status: values['status'] as string,
        payload_ciphertext: payload.ciphertext,
        payload_iv: payload.iv,
        payload_tag: payload.tag,
        payload_key_version: payload.keyVersion,
      };
      storedByKey = run;
      return { row: run, inserted: true };
    }),
    getAuthSecret: vi.fn(async () => null),
    findVersion: vi.fn(async () => ({ definition: actionDefinition })),
    findRun: vi.fn(async () => run),
    findRunForBot: vi.fn(async () => run),
    findReceipt: vi.fn(async () => receipt),
    confirmRun: vi.fn(async (_workspace: unknown, _runId: string, nextStatus: string) => {
      if (run.status !== 'pending_confirmation') return false;
      run = { ...run, status: nextStatus };
      return true;
    }),
    approveRun: vi.fn(
      async (_workspace: unknown, _runId: string, _actor: string, approve: boolean) => {
        if (run.status !== 'pending_approval') return false;
        run = { ...run, status: approve ? 'ready' : 'rejected' };
        return true;
      },
    ),
    claimRun: vi.fn(async () => {
      if (run.status !== 'ready') return null;
      run = { ...run, status: 'running' };
      return run;
    }),
    cancelRun: vi.fn(async (_workspace: unknown, _runId: string, statuses: string[]) => {
      if (!statuses.includes(run.status)) return false;
      run = { ...run, status: 'cancelled' };
      return true;
    }),
    failBeforeWrite: vi.fn(async () => {
      run = { ...run, status: 'failed' };
      return true;
    }),
    finishRunWithReceipt: vi.fn(
      async (
        _workspace: unknown,
        _run: ActionRunRow,
        input: {
          id: string;
          status: 'verified' | 'unknown' | 'failed';
          upstreamStatus: number | null;
          result: Record<string, string | number | boolean>;
        },
      ) => {
        run = { ...run, status: input.status };
        receipt = {
          id: input.id,
          action_id: actionId,
          action_version: 1,
          status: input.status,
          idempotency_key: run.idempotency_key,
          evidence_source: 'readback',
          upstream_status: input.upstreamStatus,
          verified_at: input.status === 'verified' ? new Date() : null,
          result: input.result,
          created_at: new Date(),
        };
      },
    ),
  } as unknown as ActionsRepository;
  const contacts = {
    getById: vi.fn(async () => ({
      externalId: identity.externalId,
      identityVerifiedEmail: identity.email,
      identityVerificationMethod: options.verified === false ? null : 'host_assertion',
      identityVerifiedAt: options.verified === false ? null : new Date(),
    })),
  };
  const gateway: ActionGateway = {
    read: vi.fn(async (url: URL) => ({
      status: 200,
      ok: true,
      body: url.pathname.endsWith('eligibility')
        ? { order: { customer_id: identity.externalId, status: 'unfulfilled' } }
        : {
            order: {
              customer_id: identity.externalId,
              status: options.readbackStatus ?? 'address_updated',
              reference: 'R-100',
            },
          },
    })),
    write: vi.fn(async () => null),
  };
  const bots = { get: vi.fn(async () => ({ id: botId })) };
  const audit = { record: vi.fn(async () => undefined) };
  const service = new ActionRuntimeService(
    bots as never,
    contacts as never,
    repo,
    box,
    audit,
    gateway,
  );
  return { service, repo, contacts, gateway, box, audit, run: () => run, receipt: () => receipt };
}

describe('controlled action runtime', () => {
  it('refuses unverified contacts before any connector call', async () => {
    const h = serviceHarness({ verified: false });
    await expect(
      h.service.prepareRun({
        workspaceId,
        botId,
        actionId,
        contactId: contactId as never,
        conversationId: conversationId as never,
        idempotencyKey: 'task-1',
        arguments: { orderId: 'order-1', address: '12 River Road' },
      }),
    ).rejects.toMatchObject({ code: 'unauthorized' });
    expect(h.gateway.read).not.toHaveBeenCalled();
    expect(h.repo.createRun).not.toHaveBeenCalled();
  });

  it('reuses the same idempotent run and rejects changed arguments with that key', async () => {
    const h = serviceHarness();
    const input = {
      workspaceId,
      botId,
      actionId,
      contactId: contactId as never,
      conversationId: conversationId as never,
      idempotencyKey: 'task-1',
      arguments: { orderId: 'order-1', address: '12 River Road' },
    };
    const first = await h.service.prepareRun(input);
    const second = await h.service.prepareRun(input);
    expect(second.id).toBe(first.id);
    expect(h.repo.createRun).toHaveBeenCalledTimes(1);
    expect(h.gateway.read).toHaveBeenCalledTimes(1);

    await expect(
      h.service.prepareRun({
        ...input,
        arguments: { orderId: 'order-1', address: 'Different address' },
      }),
    ).rejects.toMatchObject({ code: 'conflict' });
  });

  it('verifies after an ambiguous write and never repeats a claimed action', async () => {
    const h = serviceHarness();
    const result = await h.service.executeRun(workspaceId, h.run().id);
    expect(result.status).toBe('verified');
    expect(result.receipt).toMatchObject({
      status: 'verified',
      evidenceSource: 'readback',
      upstreamStatus: null,
      result: { reference: 'R-100' },
    });
    expect(h.gateway.write).toHaveBeenCalledTimes(1);

    const retry = await h.service.executeRun(workspaceId, h.run().id);
    expect(retry.status).toBe('verified');
    expect(h.gateway.write).toHaveBeenCalledTimes(1);
  });

  it('records an unrecognized read-back as unknown instead of claiming success', async () => {
    const h = serviceHarness({ readbackStatus: 'processing' });
    const result = await h.service.executeRun(workspaceId, h.run().id);
    expect(result.status).toBe('unknown');
    expect(result.receipt?.status).toBe('unknown');
  });

  it('honors the workspace kill switch before claiming a run', async () => {
    const h = serviceHarness({ actionsEnabled: false });
    const result = await h.service.executeRun(workspaceId, h.run().id);

    expect(result.status).toBe('cancelled');
    expect(h.repo.claimRun).not.toHaveBeenCalled();
    expect(h.gateway.write).not.toHaveBeenCalled();
  });

  it('binds confirmation to the visitor and the action version before advancing', async () => {
    const h = serviceHarness({
      runStatus: 'pending_confirmation',
      actionConfig: createBotActionSchema.parse({
        ...config,
        requiresCustomerConfirmation: true,
        requiresAgentApproval: true,
      }),
    });
    const result = await h.service.confirmRun(workspaceId, h.run().id, contactId as never, botId);

    expect(result.status).toBe('pending_approval');
    expect(h.repo.confirmRun).toHaveBeenCalledWith(workspaceId, h.run().id, 'pending_approval');
    expect(h.gateway.write).not.toHaveBeenCalled();
  });

  it('rejects a confirmation from another contact without changing the run', async () => {
    const h = serviceHarness({ runStatus: 'pending_confirmation' });

    await expect(
      h.service.confirmRun(
        workspaceId,
        h.run().id,
        '77777777-7777-4777-8777-777777777777' as never,
        botId as never,
      ),
    ).rejects.toMatchObject({ code: 'not_found' });
    expect(h.repo.confirmRun).not.toHaveBeenCalled();
  });

  it('records an agent rejection and audits the decision', async () => {
    const h = serviceHarness({ runStatus: 'pending_approval' });
    const actor = asUserId('88888888-8888-4888-8888-888888888888');

    const result = await h.service.decideApproval(workspaceId, h.run().id, actor, false);

    expect(result.status).toBe('rejected');
    expect(h.repo.approveRun).toHaveBeenCalledWith(workspaceId, h.run().id, actor, false);
    expect(h.audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'bot.action_rejected', actorUserId: actor }),
    );
    expect(h.gateway.write).not.toHaveBeenCalled();
  });
});
