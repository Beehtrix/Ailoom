// SPDX-License-Identifier: AGPL-3.0-only
import { randomBytes } from 'node:crypto';

import type { DataSource } from 'typeorm';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { createProcedureConfigSchema } from '@app/shared';

import { getTestDataSource, resetDatabase } from '../../../test/helpers/db';
import { createUser, createWorkspace } from '../../../test/helpers/factories';
import { SecretBox } from '../../common/crypto';
import { newId } from '../../common/ids';
import { asWorkspaceId } from '../../db/ids';
import { ProcedureDraftConflictError, ProceduresRepository } from './procedures.repository';

let ds: DataSource;
let repository: ProceduresRepository;
const secrets = new SecretBox([{ version: 1, key: randomBytes(32) }]);

const baseConfig = createProcedureConfigSchema.parse({
  name: 'change_address',
  description: 'Change an eligible delivery address.',
  triggerPhrases: ['change my delivery address'],
  variables: [{ name: 'address', type: 'string', maxLength: 200, sensitive: true }],
  knowledgeSourceIds: [],
  steps: [
    { type: 'collect', variable: 'address', prompt: 'What is the new address?' },
    { type: 'finish', message: 'The update was verified.' },
  ],
});

beforeAll(async () => {
  ds = await getTestDataSource();
  repository = new ProceduresRepository(ds);
});

beforeEach(async () => {
  await resetDatabase(ds);
});

async function fixture(name: string) {
  const { user } = await createUser({ ds }, { email: `${name}@example.com` });
  const workspace = await createWorkspace({ ds }, user, name);
  const credential = await ds.query<{ id: string }[]>(
    "INSERT INTO provider_credentials (workspace_id, provider, label) VALUES ($1, 'local', 'Procedure test') RETURNING id",
    [workspace.id],
  );
  const bots = await ds.query<{ id: string }[]>(
    "INSERT INTO bots (workspace_id, name, public_key, chat_credential_id, chat_model, embedding_credential_id, embedding_model, embedding_dim) VALUES ($1, 'Procedure bot', $2, $3, 'chat', $3, 'embed', 384) RETURNING id",
    [workspace.id, `pk_${name}`, credential[0]?.id],
  );
  const contacts = await ds.query<{ id: string }[]>(
    'INSERT INTO contacts (workspace_id) VALUES ($1) RETURNING id',
    [workspace.id],
  );
  const conversations = await ds.query<{ id: string }[]>(
    'INSERT INTO conversations (workspace_id, bot_id, contact_id) VALUES ($1, $2, $3) RETURNING id',
    [workspace.id, bots[0]?.id, contacts[0]?.id],
  );
  return {
    workspaceId: asWorkspaceId(workspace.id),
    botId: bots[0]?.id ?? '',
    contactId: contacts[0]?.id ?? '',
    conversationId: conversations[0]?.id ?? '',
    userId: user.id,
  };
}

async function createPublishedProcedure(f: Awaited<ReturnType<typeof fixture>>) {
  const procedureId = newId();
  await repository.transaction(async (manager) => {
    await repository.createProcedure(manager, {
      id: procedureId,
      workspaceId: f.workspaceId,
      botId: f.botId,
      name: baseConfig.name,
      config: baseConfig,
      actorUserId: f.userId,
    });
    await repository.publishDraft(manager, f.workspaceId, f.botId, procedureId);
  });
  return procedureId;
}

describe('procedure repository', () => {
  it('keeps published versions immutable while drafts are saved and restored as new versions', async () => {
    const f = await fixture('versions');
    const procedureId = newId();
    await repository.transaction(async (manager) => {
      await repository.createProcedure(manager, {
        id: procedureId,
        workspaceId: f.workspaceId,
        botId: f.botId,
        name: baseConfig.name,
        config: baseConfig,
        actorUserId: f.userId,
      });
      await repository.publishDraft(manager, f.workspaceId, f.botId, procedureId);
    });

    const updatedConfig = { ...baseConfig, description: 'Updated after review.' };
    await repository.transaction((manager) =>
      repository.saveDraft(manager, {
        workspaceId: f.workspaceId,
        botId: f.botId,
        procedureId,
        config: updatedConfig,
        actorUserId: f.userId,
      }),
    );
    const beforePublish = await repository.findVersion(f.workspaceId, procedureId, 1);
    expect(beforePublish?.config.description).toBe(baseConfig.description);
    await repository.transaction((manager) =>
      repository.publishDraft(manager, f.workspaceId, f.botId, procedureId),
    );
    expect((await repository.findVersion(f.workspaceId, procedureId, 2))?.state).toBe('published');
    expect(
      (await repository.findForBot(f.workspaceId, f.botId, procedureId))?.published_version,
    ).toBe(2);
  });

  it('does not publish a draft that changed after its simulation was reviewed', async () => {
    const f = await fixture('stale-simulation');
    const procedureId = newId();
    await repository.transaction((manager) =>
      repository.createProcedure(manager, {
        id: procedureId,
        workspaceId: f.workspaceId,
        botId: f.botId,
        name: baseConfig.name,
        config: baseConfig,
        actorUserId: f.userId,
      }),
    );
    await repository.transaction((manager) =>
      repository.saveDraft(manager, {
        workspaceId: f.workspaceId,
        botId: f.botId,
        procedureId,
        config: { ...baseConfig, description: 'Changed after simulation.' },
        actorUserId: f.userId,
      }),
    );

    await expect(
      repository.transaction((manager) =>
        repository.publishDraft(manager, f.workspaceId, f.botId, procedureId, 1),
      ),
    ).rejects.toBeInstanceOf(ProcedureDraftConflictError);
    await expect(repository.findForBot(f.workspaceId, f.botId, procedureId)).resolves.toMatchObject(
      { draft_version: 2, published_version: null },
    );
  });

  it('enforces one active run per conversation and compare-and-swap transitions across tenants', async () => {
    const a = await fixture('run-a');
    const b = await fixture('run-b');
    const procedureId = await createPublishedProcedure(a);
    const sealed = secrets.seal(JSON.stringify({ values: {} }));
    const createArgs = {
      workspaceId: a.workspaceId,
      botId: a.botId,
      procedureId,
      procedureVersion: 1,
      conversationId: a.conversationId,
      contactId: a.contactId,
      deadline: new Date(Date.now() + 60_000),
      variables: sealed,
    };
    const results = await Promise.allSettled([
      repository.createRun({ id: newId(), ...createArgs }),
      repository.createRun({ id: newId(), ...createArgs }),
    ]);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    const inserted = results.find((result) => result.status === 'fulfilled');
    if (inserted?.status !== 'fulfilled') throw new Error('one procedure run should be inserted');
    const run = inserted.value;
    const stored = await ds.query<{ variables_ciphertext: Buffer }[]>(
      'SELECT variables_ciphertext FROM bot_procedure_runs WHERE workspace_id = $1 AND id = $2',
      [a.workspaceId, run.id],
    );
    expect(stored[0]?.variables_ciphertext.equals(sealed.ciphertext)).toBe(true);
    expect(await repository.findRun(b.workspaceId, run.id)).toBeNull();

    const nextVariables = secrets.seal(JSON.stringify({ values: { address: '14 Cedar Street' } }));
    const transition = {
      workspaceId: a.workspaceId,
      runId: run.id,
      expectedVersion: 1,
      currentStep: 1,
      variables: nextVariables,
      status: 'running' as const,
      verificationStatus: 'not_started' as const,
      pendingActionRunId: null,
      outcome: null,
      leaseExpiresAt: new Date(Date.now() + 60_000),
      event: 'input_collected',
      metadata: { variable: 'address' },
    };
    const transitions = await Promise.all([
      repository.transitionRun(transition),
      repository.transitionRun(transition),
    ]);
    expect(transitions.filter((result) => result !== null)).toHaveLength(1);
    const events = await ds.query<{ event: string; run_version: number }[]>(
      'SELECT event, run_version FROM bot_procedure_run_events WHERE workspace_id = $1 AND run_id = $2 ORDER BY run_version',
      [a.workspaceId, run.id],
    );
    expect(events.map((event) => event.run_version)).toEqual([1, 2]);
    expect(events.map((event) => event.event)).toEqual(['started', 'input_collected']);
  });

  it('deduplicates external events and advances a waiting run exactly once', async () => {
    const f = await fixture('external-event');
    const procedureId = await createPublishedProcedure(f);
    const run = await repository.createRun({
      id: newId(),
      workspaceId: f.workspaceId,
      botId: f.botId,
      procedureId,
      procedureVersion: 1,
      conversationId: f.conversationId,
      contactId: f.contactId,
      deadline: new Date(Date.now() + 60_000),
      variables: secrets.seal(JSON.stringify({ values: {} })),
    });
    await repository.transitionRun({
      workspaceId: f.workspaceId,
      runId: run.id,
      expectedVersion: run.version,
      currentStep: 0,
      variables: secrets.seal(JSON.stringify({ values: {} })),
      status: 'waiting_external',
      verificationStatus: 'not_started',
      pendingActionRunId: null,
      outcome: null,
      leaseExpiresAt: null,
      externalWaitEventType: 'order.status_changed',
      nextDueAt: new Date(Date.now() + 30_000),
      retryCount: 0,
      retryBudget: 2,
      event: 'waiting_for_external_event',
    });

    await repository.enqueueExternalEvent({
      workspaceId: f.workspaceId,
      runId: run.id,
      eventId: 'provider-event-17',
      eventType: 'order.status_changed',
    });
    await repository.enqueueExternalEvent({
      workspaceId: f.workspaceId,
      runId: run.id,
      eventId: 'provider-event-17',
      eventType: 'order.status_changed',
    });
    const pending = await repository.claimPendingExternalEvents(10);
    expect(pending).toHaveLength(1);
    const advanced = await repository.advanceExternalEvent(f.workspaceId, pending[0]?.id ?? '');

    expect(advanced).toMatchObject({ status: 'running', current_step: 1 });
    expect(await repository.advanceExternalEvent(f.workspaceId, pending[0]?.id ?? '')).toBeNull();
    const storedEvents = await ds.query<{ event: string }[]>(
      `SELECT event FROM bot_procedure_run_events WHERE workspace_id = $1 AND run_id = $2
        ORDER BY run_version`,
      [f.workspaceId, run.id],
    );
    expect(storedEvents.map(({ event }) => event)).toEqual([
      'started',
      'waiting_for_external_event',
      'external_event_received',
    ]);
  });

  it('escalates an expired external wait to the existing inbox', async () => {
    const f = await fixture('external-timeout');
    const procedureId = await createPublishedProcedure(f);
    const run = await repository.createRun({
      id: newId(),
      workspaceId: f.workspaceId,
      botId: f.botId,
      procedureId,
      procedureVersion: 1,
      conversationId: f.conversationId,
      contactId: f.contactId,
      deadline: new Date(Date.now() + 60_000),
      variables: secrets.seal(JSON.stringify({ values: {} })),
    });
    await repository.transitionRun({
      workspaceId: f.workspaceId,
      runId: run.id,
      expectedVersion: run.version,
      currentStep: 0,
      variables: secrets.seal(JSON.stringify({ values: {} })),
      status: 'waiting_external',
      verificationStatus: 'not_started',
      pendingActionRunId: null,
      outcome: null,
      leaseExpiresAt: null,
      externalWaitEventType: 'account.updated',
      nextDueAt: new Date(Date.now() - 1_000),
      event: 'waiting_for_external_event',
    });

    await expect(repository.escalateExpiredRuns(new Date(), 10)).resolves.toBe(1);
    await expect(repository.findRun(f.workspaceId, run.id)).resolves.toMatchObject({
      status: 'handed_off',
      outcome: 'external_wait_timeout',
    });
    const conversationRows = await ds.query<{ status: string }[]>(
      'SELECT status FROM conversations WHERE workspace_id = $1 AND id = $2',
      [f.workspaceId, f.conversationId],
    );
    expect(conversationRows[0]?.status).toBe('needs_human');
    await expect(repository.escalateExpiredRuns(new Date(), 10)).resolves.toBe(0);
  });

  it('hands off when an external event exhausts the configured retry budget', async () => {
    const f = await fixture('external-retries');
    const procedureId = await createPublishedProcedure(f);
    const run = await repository.createRun({
      id: newId(),
      workspaceId: f.workspaceId,
      botId: f.botId,
      procedureId,
      procedureVersion: 1,
      conversationId: f.conversationId,
      contactId: f.contactId,
      deadline: new Date(Date.now() + 60_000),
      variables: secrets.seal(JSON.stringify({ values: {} })),
    });
    await repository.transitionRun({
      workspaceId: f.workspaceId,
      runId: run.id,
      expectedVersion: run.version,
      currentStep: 0,
      variables: secrets.seal(JSON.stringify({ values: {} })),
      status: 'waiting_external',
      verificationStatus: 'not_started',
      pendingActionRunId: null,
      outcome: null,
      leaseExpiresAt: null,
      externalWaitEventType: 'subscription.renewed',
      nextDueAt: new Date(Date.now() + 30_000),
      retryCount: 0,
      retryBudget: 1,
      event: 'waiting_for_external_event',
    });
    await repository.enqueueExternalEvent({
      workspaceId: f.workspaceId,
      runId: run.id,
      eventId: 'provider-event-retry-1',
      eventType: 'subscription.renewed',
    });

    const [first] = await repository.claimPendingExternalEvents(10);
    if (first === undefined) throw new Error('expected one pending external event');
    await repository.retryOrEscalateExternalEvent(first);
    const [second] = await repository.claimPendingExternalEvents(10);
    if (second === undefined) throw new Error('expected the retry to be pending');
    await repository.retryOrEscalateExternalEvent(second);

    await expect(repository.findRun(f.workspaceId, run.id)).resolves.toMatchObject({
      status: 'handed_off',
      outcome: 'retry_budget_exhausted',
    });
    const events = await ds.query<{ status: string; attempts: number }[]>(
      'SELECT status, attempts FROM bot_procedure_external_events WHERE workspace_id = $1 AND run_id = $2',
      [f.workspaceId, run.id],
    );
    expect(events[0]).toMatchObject({ status: 'ignored', attempts: 2 });
  });

  it('does not charge an agent resume against retries but escalates a failed worker attempt', async () => {
    const f = await fixture('agent-resume-retry');
    const procedureId = await createPublishedProcedure(f);
    const run = await repository.createRun({
      id: newId(),
      workspaceId: f.workspaceId,
      botId: f.botId,
      procedureId,
      procedureVersion: 1,
      conversationId: f.conversationId,
      contactId: f.contactId,
      deadline: new Date(Date.now() + 60_000),
      variables: secrets.seal(JSON.stringify({ values: {} })),
    });
    const waiting = await repository.transitionRun({
      workspaceId: f.workspaceId,
      runId: run.id,
      expectedVersion: run.version,
      currentStep: 0,
      variables: secrets.seal(JSON.stringify({ values: {} })),
      status: 'waiting_external',
      verificationStatus: 'not_started',
      pendingActionRunId: null,
      outcome: null,
      leaseExpiresAt: null,
      externalWaitEventType: 'account.updated',
      nextDueAt: new Date(Date.now() + 30_000),
      retryCount: 0,
      retryBudget: 0,
      event: 'waiting_for_external_event',
    });
    if (waiting === null) throw new Error('expected waiting run');
    await repository.transitionRun({
      workspaceId: f.workspaceId,
      runId: run.id,
      expectedVersion: waiting.version,
      currentStep: 1,
      variables: secrets.seal(JSON.stringify({ values: {} })),
      status: 'running',
      verificationStatus: 'not_started',
      pendingActionRunId: null,
      outcome: null,
      leaseExpiresAt: new Date(0),
      externalWaitEventType: null,
      nextDueAt: null,
      retryCount: 0,
      retryBudget: 0,
      event: 'external_wait_skipped_by_agent',
    });

    const claimed = await repository.claimStaleRunningRuns(10);
    expect(claimed).toHaveLength(1);
    expect(claimed[0]?.retry_count).toBe(0);
    await ds.query(
      "UPDATE bot_procedure_runs SET lease_expires_at = now() - interval '1 second' WHERE workspace_id = $1 AND id = $2",
      [f.workspaceId, run.id],
    );

    await expect(repository.claimStaleRunningRuns(10)).resolves.toHaveLength(0);
    await expect(repository.findRun(f.workspaceId, run.id)).resolves.toMatchObject({
      status: 'handed_off',
      outcome: 'retry_budget_exhausted',
    });
  });

  it('requires a verified email for opt-in and suppresses queued follow-up after opt-out', async () => {
    const f = await fixture('follow-up');
    const procedureId = await createPublishedProcedure(f);
    const run = await repository.createRun({
      id: newId(),
      workspaceId: f.workspaceId,
      botId: f.botId,
      procedureId,
      procedureVersion: 1,
      conversationId: f.conversationId,
      contactId: f.contactId,
      deadline: new Date(Date.now() + 7 * 86_400_000),
      variables: secrets.seal(JSON.stringify({ values: {} })),
    });
    await repository.transitionRun({
      workspaceId: f.workspaceId,
      runId: run.id,
      expectedVersion: run.version,
      currentStep: 0,
      variables: secrets.seal(JSON.stringify({ values: {} })),
      status: 'waiting_external',
      verificationStatus: 'not_started',
      pendingActionRunId: null,
      outcome: null,
      leaseExpiresAt: null,
      externalWaitEventType: 'account.updated',
      nextDueAt: new Date(Date.now() + 86_400_000),
      event: 'waiting_for_external_event',
    });
    await expect(
      repository.setFollowUpPreference(f.workspaceId, f.contactId, true),
    ).rejects.toMatchObject({
      code: 'forbidden',
    });
    await ds.query(
      `UPDATE contacts
          SET identity_verified_at = now(), identity_verified_email = 'verified@example.com'
        WHERE workspace_id = $1 AND id = $2`,
      [f.workspaceId, f.contactId],
    );
    await repository.setFollowUpPreference(f.workspaceId, f.contactId, true);
    await ds.query(
      "UPDATE bot_procedure_runs SET follow_up_due_at = now() - interval '1 minute' WHERE workspace_id = $1 AND id = $2",
      [f.workspaceId, run.id],
    );
    const enqueue = vi.fn(() => Promise.resolve());
    await expect(repository.enqueueDueFollowUps(enqueue)).resolves.toBe(1);
    expect(enqueue).toHaveBeenCalledWith(
      expect.objectContaining({ email: 'verified@example.com', followUpNumber: 1 }),
      expect.anything(),
    );
    await repository.setFollowUpPreference(f.workspaceId, f.contactId, false);
    await expect(repository.enqueueDueFollowUps(enqueue)).resolves.toBe(0);
    const stored = await ds.query<{ follow_up_due_at: Date | null; follow_up_count: number }[]>(
      'SELECT follow_up_due_at, follow_up_count FROM bot_procedure_runs WHERE workspace_id = $1 AND id = $2',
      [f.workspaceId, run.id],
    );
    expect(stored[0]).toMatchObject({ follow_up_due_at: null, follow_up_count: 1 });
  });
});
