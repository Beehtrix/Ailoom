// SPDX-License-Identifier: AGPL-3.0-only
import type { DataSource } from 'typeorm';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { createProcedureConfigSchema } from '@app/shared';

import { getTestDataSource, resetDatabase } from '../../../test/helpers/db';
import { createUser, createWorkspace } from '../../../test/helpers/factories';
import { newId } from '../../common/ids';
import { asWorkspaceId, type UserId, type WorkspaceId } from '../../db/ids';
import { ProceduresRepository } from '../procedures/procedures.repository';
import { TaskQualityRepository } from './task-quality.repository';
import { TaskQualityService } from './task-quality.service';

let ds: DataSource;
let procedures: ProceduresRepository;
let repository: TaskQualityRepository;
let service: TaskQualityService;
let auditRecord: ReturnType<typeof vi.fn>;
let workspaceId: WorkspaceId;
let otherWorkspaceId: WorkspaceId;
let botId: string;
let otherBotId: string;
let ownerId: string;
let procedureId: string;
let otherProcedureId: string;
let actionId: string;
let runDay: string;

const procedureConfig = createProcedureConfigSchema.parse({
  name: 'order_status',
  description: 'Find the status of an order.',
  triggerPhrases: ['where is my order'],
  variables: [],
  knowledgeSourceIds: [],
  steps: [{ type: 'finish', message: 'The order status was verified.' }],
});

function sealedVariables() {
  return {
    ciphertext: Buffer.from('encrypted task variables'),
    iv: Buffer.alloc(12, 1),
    tag: Buffer.alloc(16, 2),
    keyVersion: 1,
  };
}

async function createBot(workspace: WorkspaceId, name: string): Promise<string> {
  const credentials = await ds.query<{ id: string }[]>(
    `INSERT INTO provider_credentials (workspace_id, provider, label)
     VALUES ($1, 'mock', $2) RETURNING id`,
    [workspace, `Credential ${name}`],
  );
  const bots = await ds.query<{ id: string }[]>(
    `INSERT INTO bots (workspace_id, name, public_key, chat_credential_id, chat_model,
                       embedding_credential_id, embedding_model, embedding_dim)
     VALUES ($1, $2, $3, $4, 'mock-chat', $4, 'mock-embed', 384) RETURNING id`,
    [workspace, name, `pk_quality_${name}_${newId()}`, credentials[0]?.id],
  );
  return bots[0]?.id ?? '';
}

async function createPublishedProcedure(
  workspace: WorkspaceId,
  bot: string,
  actor: string,
): Promise<string> {
  const id = newId();
  await procedures.transaction(async (manager) => {
    await procedures.createProcedure(manager, {
      id,
      workspaceId: workspace,
      botId: bot,
      name: procedureConfig.name,
      config: procedureConfig,
      actorUserId: actor,
    });
    await procedures.publishDraft(manager, workspace, bot, id);
  });
  return id;
}

async function createTaskRun(input: {
  workspace: WorkspaceId;
  bot: string;
  procedure: string;
  actor: string;
  contact?: string;
  conversation?: string;
  status: 'completed' | 'handed_off' | 'failed';
  verification: 'verified' | 'unknown' | 'failed';
  outcome: string;
  finishedAt: string;
}) {
  const contact =
    input.contact ??
    (
      await ds.query<{ id: string }[]>(
        'INSERT INTO contacts (workspace_id, name) VALUES ($1, $2) RETURNING id',
        [input.workspace, 'Fixture contact'],
      )
    )[0]?.id ??
    '';
  const conversation =
    input.conversation ??
    (
      await ds.query<{ id: string }[]>(
        `INSERT INTO conversations (workspace_id, bot_id, contact_id, created_at)
     VALUES ($1, $2, $3, $4) RETURNING id`,
        [input.workspace, input.bot, contact, input.finishedAt],
      )
    )[0]?.id ??
    '';
  const run = await procedures.createRun({
    id: newId(),
    workspaceId: input.workspace,
    botId: input.bot,
    procedureId: input.procedure,
    procedureVersion: 1,
    conversationId: conversation,
    contactId: contact,
    deadline: new Date(Date.now() + 60_000),
    variables: sealedVariables(),
  });
  const terminal = await procedures.transitionRun({
    workspaceId: input.workspace,
    runId: run.id,
    expectedVersion: run.version,
    currentStep: 0,
    variables: sealedVariables(),
    status: input.status,
    verificationStatus: input.verification,
    pendingActionRunId: null,
    outcome: input.outcome,
    leaseExpiresAt: null,
    event: input.status === 'handed_off' ? 'handed_off' : input.status,
    actorUserId: input.actor,
    ...(input.status === 'handed_off' ? { metadata: { reason: input.outcome } } : {}),
  });
  expect(terminal).not.toBeNull();
  await ds.query(
    'UPDATE bot_procedure_runs SET created_at = $3, finished_at = $3 WHERE workspace_id = $1 AND id = $2',
    [input.workspace, run.id, input.finishedAt],
  );
  return { runId: run.id, contactId: contact, conversationId: conversation };
}

beforeAll(async () => {
  ds = await getTestDataSource();
  procedures = new ProceduresRepository(ds);
  repository = new TaskQualityRepository(ds);
  auditRecord = vi.fn(() => Promise.resolve());
  service = new TaskQualityService(repository, { record: auditRecord } as never);
});

beforeEach(async () => {
  await resetDatabase(ds);
  const { user: owner } = await createUser({ ds }, { email: 'task-quality-owner@example.com' });
  const { user: otherOwner } = await createUser(
    { ds },
    { email: 'task-quality-other@example.com' },
  );
  ownerId = owner.id;
  workspaceId = asWorkspaceId((await createWorkspace({ ds }, owner, 'Task quality')).id);
  otherWorkspaceId = asWorkspaceId((await createWorkspace({ ds }, otherOwner, 'Other quality')).id);
  botId = await createBot(workspaceId, 'Task quality bot');
  otherBotId = await createBot(otherWorkspaceId, 'Other bot');
  procedureId = await createPublishedProcedure(workspaceId, botId, ownerId);
  otherProcedureId = await createPublishedProcedure(otherWorkspaceId, otherBotId, otherOwner.id);
  runDay = new Date(Date.now() - 10 * 86_400_000).toISOString().slice(0, 10);
});

describe('TaskQualityService integration', () => {
  it('attributes verified outcomes, customer feedback, action receipts, simulation results and repeat contact', async () => {
    const finishedAt = `${runDay}T09:00:00.000Z`;
    const verified = await createTaskRun({
      workspace: workspaceId,
      bot: botId,
      procedure: procedureId,
      actor: ownerId,
      status: 'completed',
      verification: 'verified',
      outcome: 'completed',
      finishedAt,
    });
    const repeatedConversation = await ds.query<{ id: string }[]>(
      `INSERT INTO conversations (workspace_id, bot_id, contact_id, created_at)
       VALUES ($1, $2, $3, $4) RETURNING id`,
      [
        workspaceId,
        botId,
        verified.contactId,
        new Date(new Date(finishedAt).getTime() + 2 * 86_400_000),
      ],
    );

    const action = await ds.query<{ id: string }[]>(
      `INSERT INTO bot_actions (workspace_id, bot_id, name, definition, version, enabled)
       VALUES ($1, $2, 'Read order', '{}'::jsonb, 1, true) RETURNING id`,
      [workspaceId, botId],
    );
    actionId = action[0]?.id ?? '';
    await ds.query(
      `INSERT INTO bot_action_versions (workspace_id, bot_id, action_id, version, definition)
       VALUES ($1, $2, $3, 1, '{}'::jsonb)`,
      [workspaceId, botId, actionId],
    );
    const actionRunId = newId();
    await ds.query(
      `INSERT INTO bot_action_runs
         (id, workspace_id, bot_id, action_id, action_version, conversation_id, contact_id,
          procedure_run_id, idempotency_key, request_hash, payload_ciphertext, payload_iv,
          payload_tag, payload_key_version, status, created_at)
       VALUES ($1, $2, $3, $4, 1, $5, $6, $7, 'quality-run', 'hash', $8, $9, $10, 1, 'verified', $11)`,
      [
        actionRunId,
        workspaceId,
        botId,
        actionId,
        verified.conversationId,
        verified.contactId,
        verified.runId,
        Buffer.from('encrypted action payload'),
        Buffer.alloc(12, 1),
        Buffer.alloc(16, 2),
        finishedAt,
      ],
    );
    await ds.query(
      `INSERT INTO bot_action_receipts
         (workspace_id, run_id, action_id, action_version, status, idempotency_key,
          evidence_source, verified_at, result)
       VALUES ($1, $2, $3, 1, 'verified', 'quality-run', 'readback', $4, $5::jsonb)`,
      [
        workspaceId,
        actionRunId,
        actionId,
        finishedAt,
        JSON.stringify({ privateOrderReference: 'secret-receipt-value' }),
      ],
    );

    const aiMessage = await ds.query<{ id: string }[]>(
      `INSERT INTO messages (workspace_id, conversation_id, role, content)
       VALUES ($1, $2, 'ai', 'The requested status was verified.') RETURNING id`,
      [workspaceId, verified.conversationId],
    );
    await ds.query(
      `INSERT INTO generation_traces
         (workspace_id, bot_id, conversation_id, message_id, origin, decision, chat_model,
          input_tokens, output_tokens, embedding_tokens, cost_usd, latency_ms, request_snapshot)
       VALUES ($1, $2, $3, $4, 'widget', 'answered', 'support-model', 100, 20, 10,
               0.750000, 800, $5::jsonb)`,
      [
        workspaceId,
        botId,
        verified.conversationId,
        aiMessage[0]?.id,
        JSON.stringify({
          procedure: { runId: verified.runId, status: 'completed', variables: 'private' },
        }),
      ],
    );

    const confirmed = await procedures.transaction((manager) =>
      procedures.recordCustomerResolutionFeedback({
        workspaceId,
        botId,
        contactId: verified.contactId,
        conversationId: verified.conversationId,
        messageId: aiMessage[0]?.id ?? '',
        rating: 1,
        manager,
      }),
    );
    expect(confirmed).toBe(true);

    await procedures.recordSimulationRun({
      workspaceId,
      botId,
      procedureId,
      procedureVersion: 1,
      passed: false,
      casesTotal: 10,
      casesPassed: 8,
      createdBy: ownerId,
    });

    const handedOff = await createTaskRun({
      workspace: workspaceId,
      bot: botId,
      procedure: procedureId,
      actor: ownerId,
      status: 'handed_off',
      verification: 'unknown',
      outcome: 'stale_action_version',
      finishedAt: `${runDay}T10:00:00.000Z`,
    });
    const report = await service.report(workspaceId, { from: runDay, to: runDay });
    expect(report.procedures).toHaveLength(1);
    expect(report.procedures[0]).toMatchObject({
      sampleSize: 2,
      starts: 2,
      verifiedCompletions: 1,
      customerConfirmed: 1,
      interventions: 1,
      handoffRate: 0.5,
      repeatContacts: 1,
      repeatContactSample: 2,
      totalCostUsd: '0.750000',
      costPerVerifiedCompletionUsd: '0.750000',
      actionRuns: 1,
      actionResultSample: 1,
      actionErrorRate: 0,
      simulationCases: 10,
      simulationPassRate: 0.8,
      safetyFailures: 1,
    });
    expect(report.actions[0]).toMatchObject({
      actionId,
      attempts: 1,
      resultSample: 1,
      verified: 1,
      totalCostUsd: '0.750000',
    });

    const detail = await service.runDetail(workspaceId, verified.runId);
    expect(detail.actions[0]).toMatchObject({
      actionName: 'Read order',
      receiptStatus: 'verified',
      evidenceSource: 'readback',
    });
    expect(detail.traces[0]).toMatchObject({ model: 'support-model', decision: 'answered' });
    expect(JSON.stringify(detail)).not.toContain('secret-receipt-value');
    expect(JSON.stringify(detail)).not.toContain('private');

    const queue = await service.reviewQueue(workspaceId, { from: runDay, to: runDay });
    expect(queue.data.map((row) => row.runId)).toContain(handedOff.runId);
    expect(JSON.stringify(queue)).not.toContain('secret-receipt-value');

    const versionAfterConfirmation = await ds.query<{ version: number }[]>(
      'SELECT version FROM bot_procedure_runs WHERE workspace_id = $1 AND id = $2',
      [workspaceId, verified.runId],
    );
    const duplicateConfirmation = await procedures.transaction((manager) =>
      procedures.recordCustomerResolutionFeedback({
        workspaceId,
        botId,
        contactId: verified.contactId,
        conversationId: verified.conversationId,
        messageId: aiMessage[0]?.id ?? '',
        rating: 1,
        manager,
      }),
    );
    expect(duplicateConfirmation).toBe(true);
    expect(
      await ds.query<{ version: number }[]>(
        'SELECT version FROM bot_procedure_runs WHERE workspace_id = $1 AND id = $2',
        [workspaceId, verified.runId],
      ),
    ).toEqual(versionAfterConfirmation);
    await procedures.transaction((manager) =>
      procedures.recordCustomerResolutionFeedback({
        workspaceId,
        botId,
        contactId: verified.contactId,
        conversationId: verified.conversationId,
        messageId: aiMessage[0]?.id ?? '',
        rating: -1,
        manager,
      }),
    );
    await expect(
      ds.query<{ customer_resolution_feedback: number; customer_confirmed_at: Date | null }[]>(
        'SELECT customer_resolution_feedback, customer_confirmed_at FROM bot_procedure_runs WHERE workspace_id = $1 AND id = $2',
        [workspaceId, verified.runId],
      ),
    ).resolves.toMatchObject([{ customer_resolution_feedback: -1, customer_confirmed_at: null }]);

    await expect(
      service.report(workspaceId, { from: runDay, to: runDay, botId: otherBotId }),
    ).rejects.toMatchObject({
      code: 'not_found',
    });
    await expect(
      service.runDetail(
        workspaceId,
        (
          await createTaskRun({
            workspace: otherWorkspaceId,
            bot: otherBotId,
            procedure: otherProcedureId,
            actor: ownerId,
            status: 'completed',
            verification: 'verified',
            outcome: 'completed',
            finishedAt,
          })
        ).runId,
      ),
    ).rejects.toMatchObject({ code: 'not_found' });
    expect(repeatedConversation[0]?.id).toBeTruthy();
  });

  it('stores a review and its audit record without retaining task data', async () => {
    const run = await createTaskRun({
      workspace: workspaceId,
      bot: botId,
      procedure: procedureId,
      actor: ownerId,
      status: 'failed',
      verification: 'failed',
      outcome: 'failed',
      finishedAt: `${runDay}T11:00:00.000Z`,
    });
    const result = await service.saveReview(workspaceId, run.runId, ownerId as UserId, {
      score: 'poor',
      reason: 'incorrect_result',
    });
    expect(result).toMatchObject({ runId: run.runId, score: 'poor', reason: 'incorrect_result' });
    expect(auditRecord).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'bot.procedure_run_reviewed',
        targetId: run.runId,
        metadata: { score: 'poor', reason: 'incorrect_result' },
      }),
      expect.anything(),
    );
    await expect(
      ds.query<{ score: string; reason: string; reviewed_by: string }[]>(
        'SELECT score, reason, reviewed_by FROM bot_procedure_reviews WHERE workspace_id = $1 AND run_id = $2',
        [workspaceId, run.runId],
      ),
    ).resolves.toMatchObject([{ score: 'poor', reason: 'incorrect_result', reviewed_by: ownerId }]);
    await expect(service.runDetail(otherWorkspaceId, run.runId)).rejects.toMatchObject({
      code: 'not_found',
    });
  });
});
