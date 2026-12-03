// SPDX-License-Identifier: AGPL-3.0-only
import type { DataSource } from 'typeorm';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { getTestDataSource, resetDatabase } from '../../../test/helpers/db';
import { createUser, createWorkspace } from '../../../test/helpers/factories';
import { newId } from '../../common/ids';
import { asWorkspaceId } from '../../db/ids';
import { ActionsRepository } from './actions.repository';

let ds: DataSource;
let repository: ActionsRepository;

beforeAll(async () => {
  ds = await getTestDataSource();
  repository = new ActionsRepository(ds);
});

beforeEach(async () => {
  await resetDatabase(ds);
});

async function fixture(name: string) {
  const { user } = await createUser({ ds }, { email: name + '@example.com' });
  const workspace = await createWorkspace({ ds }, user, name);
  const credentials = await ds.query<{ id: string }[]>(
    "INSERT INTO provider_credentials (workspace_id, provider, label) VALUES ($1, 'local', 'Action test') RETURNING id",
    [workspace.id],
  );
  const credentialId = credentials[0]?.id;
  if (credentialId === undefined) throw new Error('credential insert returned no id');
  const bots = await ds.query<{ id: string }[]>(
    "INSERT INTO bots (workspace_id, name, public_key, chat_credential_id, chat_model, embedding_credential_id, embedding_model, embedding_dim) VALUES ($1, 'Action bot', $2, $3, 'chat', $3, 'embed', 384) RETURNING id",
    [workspace.id, 'pk_' + name, credentialId],
  );
  const botId = bots[0]?.id;
  if (botId === undefined) throw new Error('bot insert returned no id');
  const contacts = await ds.query<{ id: string }[]>(
    "INSERT INTO contacts (workspace_id, external_id, identity_verified_at, identity_verification_method) VALUES ($1, 'customer-1', now(), 'host_assertion') RETURNING id",
    [workspace.id],
  );
  const contactId = contacts[0]?.id;
  if (contactId === undefined) throw new Error('contact insert returned no id');
  const conversations = await ds.query<{ id: string }[]>(
    'INSERT INTO conversations (workspace_id, bot_id, contact_id) VALUES ($1, $2, $3) RETURNING id',
    [workspace.id, botId, contactId],
  );
  const conversationId = conversations[0]?.id;
  if (conversationId === undefined) throw new Error('conversation insert returned no id');
  const actionId = newId();
  await ds.query(
    "INSERT INTO bot_actions (id, workspace_id, bot_id, name, definition, version, enabled) VALUES ($1, $2, $3, 'cancel_order', '{}'::jsonb, 1, true)",
    [actionId, workspace.id, botId],
  );
  await ds.query(
    "INSERT INTO bot_action_versions (workspace_id, bot_id, action_id, version, definition) VALUES ($1, $2, $3, 1, '{}'::jsonb)",
    [workspace.id, botId, actionId],
  );
  return { workspace, botId, contactId, conversationId, actionId };
}

function sealedPayload() {
  return {
    ciphertext: Buffer.from('encrypted'),
    iv: Buffer.alloc(12, 1),
    tag: Buffer.alloc(16, 2),
    keyVersion: 1,
  };
}

describe('controlled action repository', () => {
  it('serializes concurrent idempotent deliveries and returns the existing run', async () => {
    const { workspace, botId, contactId, conversationId, actionId } = await fixture('idem');
    const workspaceId = asWorkspaceId(workspace.id);
    const args = {
      botId,
      actionId,
      actionVersion: 1,
      conversationId,
      contactId,
      idempotencyKey: 'task-01',
      requestHash: 'same-request-hash',
      payload: sealedPayload(),
      status: 'ready',
      callsPerHour: 5,
      requiresConfirmation: false,
      requiresApproval: false,
    };

    const [first, second] = await Promise.all([
      repository.createRun(workspaceId, { ...args, id: newId() }),
      repository.createRun(workspaceId, { ...args, id: newId() }),
    ]);

    expect([first.inserted, second.inserted].sort()).toEqual([false, true]);
    expect(first.row.id).toBe(second.row.id);
    expect(await repository.findRun(workspaceId, first.row.id)).not.toBeNull();
  });

  it('enforces per-contact rate limits inside the serialized transaction', async () => {
    const { workspace, botId, contactId, conversationId, actionId } = await fixture('rate');
    const workspaceId = asWorkspaceId(workspace.id);
    const args = {
      botId,
      actionId,
      actionVersion: 1,
      conversationId,
      contactId,
      requestHash: 'request',
      payload: sealedPayload(),
      status: 'ready',
      callsPerHour: 1,
      requiresConfirmation: false,
      requiresApproval: false,
    };
    await repository.createRun(workspaceId, {
      ...args,
      id: newId(),
      idempotencyKey: 'one',
    });

    await expect(
      repository.createRun(workspaceId, {
        ...args,
        id: newId(),
        idempotencyKey: 'two',
      }),
    ).rejects.toMatchObject({ code: 'rate_limited' });
  });

  it('keeps run claims tenant-scoped, single-winner, and receipts immutable', async () => {
    const a = await fixture('tenant-a');
    const b = await fixture('tenant-b');
    const workspaceA = asWorkspaceId(a.workspace.id);
    const created = await repository.createRun(workspaceA, {
      id: newId(),
      botId: a.botId,
      actionId: a.actionId,
      actionVersion: 1,
      conversationId: a.conversationId,
      contactId: a.contactId,
      idempotencyKey: 'run-1',
      requestHash: 'hash',
      payload: sealedPayload(),
      status: 'ready',
      callsPerHour: 5,
      requiresConfirmation: false,
      requiresApproval: false,
    });
    const otherWorkspace = asWorkspaceId(b.workspace.id);
    expect(await repository.findRun(otherWorkspace, created.row.id)).toBeNull();

    const [claimA, claimB] = await Promise.all([
      repository.claimRun(workspaceA, created.row.id),
      repository.claimRun(workspaceA, created.row.id),
    ]);
    expect([claimA, claimB].filter((claim) => claim !== null)).toHaveLength(1);
    await repository.finishRunWithReceipt(workspaceA, created.row, {
      id: newId(),
      status: 'verified',
      upstreamStatus: null,
      result: { status: 'complete' },
    });
    await expect(
      ds.query("UPDATE bot_action_receipts SET status = 'failed' WHERE workspace_id = $1", [
        workspaceA,
      ]),
    ).rejects.toThrow(/immutable/);
    expect(await repository.findReceipt(workspaceA, created.row.id)).toMatchObject({
      status: 'verified',
      evidence_source: 'readback',
    });
  });

  it('allows only one visitor confirmation and one agent approval decision', async () => {
    const { workspace, botId, contactId, conversationId, actionId } = await fixture('decisions');
    const workspaceId = asWorkspaceId(workspace.id);
    const confirmation = await repository.createRun(workspaceId, {
      id: newId(),
      botId,
      actionId,
      actionVersion: 1,
      conversationId,
      contactId,
      idempotencyKey: 'confirmation-race',
      requestHash: 'confirmation-hash',
      payload: sealedPayload(),
      status: 'pending_confirmation',
      callsPerHour: 5,
      requiresConfirmation: true,
      requiresApproval: false,
    });
    const confirmations = await Promise.all([
      repository.confirmRun(workspaceId, confirmation.row.id, 'ready'),
      repository.confirmRun(workspaceId, confirmation.row.id, 'ready'),
    ]);
    expect(confirmations.filter(Boolean)).toHaveLength(1);

    const approval = await repository.createRun(workspaceId, {
      id: newId(),
      botId,
      actionId,
      actionVersion: 1,
      conversationId,
      contactId,
      idempotencyKey: 'approval-race',
      requestHash: 'approval-hash',
      payload: sealedPayload(),
      status: 'pending_approval',
      callsPerHour: 5,
      requiresConfirmation: false,
      requiresApproval: true,
    });
    const decisions = await Promise.all([
      repository.approveRun(workspaceId, approval.row.id, newId(), true),
      repository.approveRun(workspaceId, approval.row.id, newId(), false),
    ]);
    expect(decisions.filter(Boolean)).toHaveLength(1);
    const current = await repository.findRun(workspaceId, approval.row.id);
    expect(['ready', 'rejected']).toContain(current?.status);
  });

  it('keeps the workspace action control off until an admin enables it', async () => {
    const { workspace } = await fixture('kill-switch');
    const workspaceId = asWorkspaceId(workspace.id);

    expect(await repository.getControl(workspaceId)).toBeNull();
    expect(await repository.setControl(workspaceId, true)).toMatchObject({ enabled: true });
    expect(await repository.getControl(workspaceId)).toMatchObject({ enabled: true });
    expect(await repository.setControl(workspaceId, false)).toMatchObject({ enabled: false });
  });
});
