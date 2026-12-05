// SPDX-License-Identifier: AGPL-3.0-only
import type { DataSource } from 'typeorm';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDataSource, resetDatabase } from '../../../test/helpers/db';
import { createUser, createWorkspace } from '../../../test/helpers/factories';
import { newId } from '../../common/ids';
import { asWorkspaceId, type UserId, type WorkspaceId } from '../../db/ids';
import { ImprovementsRepository } from './improvements.repository';
import { ImprovementsService } from './improvements.service';

let ds: DataSource;
let repository: ImprovementsRepository;
let service: ImprovementsService;
let workspaceId: WorkspaceId;
let otherWorkspaceId: WorkspaceId;
let botId: string;
let otherBotId: string;
let ownerId: UserId;
let contactId: string;
let conversationId: string;
let visitorMessageId: string;
let procedureId: string;
let issueDay: string;

async function createBot(workspace: WorkspaceId, name: string): Promise<string> {
  const credentials = await ds.query<{ id: string }[]>(
    `INSERT INTO provider_credentials (workspace_id, provider, label)
     VALUES ($1, 'mock', $2) RETURNING id`,
    [workspace, `Credential ${name}`],
  );
  const id = credentials[0]?.id;
  if (id === undefined) throw new Error('Expected a mock provider credential.');
  const bots = await ds.query<{ id: string }[]>(
    `INSERT INTO bots (workspace_id, name, public_key, chat_credential_id, chat_model,
                       embedding_credential_id, embedding_model, embedding_dim)
     VALUES ($1, $2, $3, $4, 'mock-chat', $4, 'mock-embed', 384) RETURNING id`,
    [workspace, name, `pk_improvements_${newId()}`, id],
  );
  const botId = bots[0]?.id;
  if (botId === undefined) throw new Error('Expected the bot insert to return an id.');
  return botId;
}

async function createConversation(input: {
  contactId: string;
  handoff?: boolean;
  createdAt: string;
}): Promise<string> {
  const rows = await ds.query<{ id: string }[]>(
    `INSERT INTO conversations
       (workspace_id, bot_id, contact_id, status, handoff_reason, handoff_requested_at, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
    [
      workspaceId,
      botId,
      input.contactId,
      input.handoff ? 'needs_human' : 'ai',
      input.handoff ? 'no_answer' : null,
      input.handoff ? input.createdAt : null,
      input.createdAt,
    ],
  );
  const id = rows[0]?.id;
  if (id === undefined) throw new Error('Expected the conversation insert to return an id.');
  return id;
}

async function addVisitorMessage(
  conversation: string,
  content: string,
  at: string,
): Promise<string> {
  const rows = await ds.query<{ id: string }[]>(
    `INSERT INTO messages (workspace_id, conversation_id, role, content, created_at)
     VALUES ($1, $2, 'visitor', $3, $4) RETURNING id`,
    [workspaceId, conversation, content, at],
  );
  const id = rows[0]?.id;
  if (id === undefined) throw new Error('Expected the visitor message insert to return an id.');
  return id;
}

beforeAll(async () => {
  ds = await getTestDataSource();
  repository = new ImprovementsRepository(ds);
  service = new ImprovementsService(
    repository,
    { now: () => new Date('2026-12-05T12:00:00.000Z') },
    { record: vi.fn(() => Promise.resolve()) },
  );
});

beforeEach(async () => {
  await resetDatabase(ds);
  const { user: owner } = await createUser({ ds }, { email: 'improvements-owner@example.com' });
  const { user: otherOwner } = await createUser(
    { ds },
    { email: 'improvements-other@example.com' },
  );
  ownerId = owner.id as UserId;
  workspaceId = asWorkspaceId((await createWorkspace({ ds }, owner, 'Improvement workspace')).id);
  otherWorkspaceId = asWorkspaceId(
    (await createWorkspace({ ds }, otherOwner, 'Other improvement workspace')).id,
  );
  botId = await createBot(workspaceId, 'Improvement bot');
  otherBotId = await createBot(otherWorkspaceId, 'Other improvement bot');
  const contacts = await ds.query<{ id: string }[]>(
    `INSERT INTO contacts (workspace_id, name) VALUES ($1, 'Fixture visitor') RETURNING id`,
    [workspaceId],
  );
  contactId = contacts[0]?.id ?? '';
  issueDay = '2026-12-02';
  conversationId = await createConversation({
    contactId,
    handoff: true,
    createdAt: `${issueDay}T10:00:00.000Z`,
  });
  visitorMessageId = await addVisitorMessage(
    conversationId,
    'Where is my order shipment status?',
    `${issueDay}T10:01:00.000Z`,
  );
  await ds.query(
    `INSERT INTO generation_traces
       (workspace_id, bot_id, conversation_id, origin, trigger_message_id, decision, decision_reason, created_at)
     VALUES ($1, $2, $3, 'widget', $4, 'escalated', 'no_knowledge', $5)`,
    [workspaceId, botId, conversationId, visitorMessageId, `${issueDay}T10:01:01.000Z`],
  );
  await ds.query(
    `INSERT INTO messages (workspace_id, conversation_id, role, content, feedback, feedback_at, created_at)
     VALUES ($1, $2, 'ai', 'I could not find a current shipment status.', -1, $3, $3)`,
    [workspaceId, conversationId, `${issueDay}T10:02:00.000Z`],
  );
  const repeatConversationId = await createConversation({
    contactId,
    handoff: true,
    createdAt: `${issueDay}T11:00:00.000Z`,
  });
  await addVisitorMessage(
    repeatConversationId,
    'Please help with my shipment.',
    `${issueDay}T11:01:00.000Z`,
  );

  const procedures = await ds.query<{ id: string }[]>(
    `INSERT INTO bot_procedures (workspace_id, bot_id, name, published_version, enabled)
     VALUES ($1, $2, 'Order status lookup', 1, true) RETURNING id`,
    [workspaceId, botId],
  );
  procedureId = procedures[0]?.id ?? '';
  if (procedureId === '') throw new Error('Expected procedure insert to return an id.');
  await ds.query(
    `INSERT INTO bot_procedure_versions
       (workspace_id, bot_id, procedure_id, version, state, config, created_by)
     VALUES ($1, $2, $3, 1, 'published', $4::jsonb, $5)`,
    [workspaceId, botId, procedureId, JSON.stringify({ name: 'order_status', steps: [] }), ownerId],
  );
  await ds.query(
    `INSERT INTO bot_procedure_runs
       (workspace_id, bot_id, procedure_id, procedure_version, conversation_id, contact_id,
        variables_ciphertext, variables_iv, variables_tag, variables_key_version, status,
        verification_status, deadline, outcome, created_at, updated_at, finished_at)
     VALUES ($1, $2, $3, 1, $4, $5, $6, $7, $8, 1, 'failed', 'failed', $9,
             'Could not read shipping provider', $10, $10, $10)`,
    [
      workspaceId,
      botId,
      procedureId,
      conversationId,
      contactId,
      Buffer.from('encrypted variables'),
      Buffer.alloc(12, 1),
      Buffer.alloc(16, 2),
      new Date(`${issueDay}T12:00:00.000Z`),
      new Date(`${issueDay}T10:03:00.000Z`),
    ],
  );
});

describe('ImprovementsService integration', () => {
  it('groups unanswered questions, failed procedures, repeated handoffs and complaints without storing customer text as labels', async () => {
    const result = await service.groups(workspaceId, { from: issueDay, to: issueDay, botId });

    expect(result.totalIssues).toBe(5);
    expect(new Set(result.groups.map(({ issueType }) => issueType))).toEqual(
      new Set([
        'unanswered_question',
        'procedure_failure',
        'repeated_handoff',
        'customer_complaint',
      ]),
    );
    expect(
      result.groups.find(({ issueType }) => issueType === 'repeated_handoff')?.occurrenceCount,
    ).toBe(2);
    const unanswered = result.groups.find(({ issueType }) => issueType === 'unanswered_question');
    expect(unanswered?.examples[0]?.text).toContain('order shipment');
    const persisted = await ds.query<{ id: string; label: string }[]>(
      `SELECT id, label FROM support_improvement_groups WHERE workspace_id = $1`,
      [workspaceId],
    );
    expect(persisted.find(({ id }) => id === unanswered?.id)?.label).toBe(
      'Related unanswered questions',
    );
    expect(persisted.some(({ label }) => label.includes('order shipment'))).toBe(false);

    await expect(
      service.groups(workspaceId, { from: issueDay, to: issueDay, botId: otherBotId }),
    ).rejects.toMatchObject({ code: 'not_found' });
    await expect(
      service.groups(otherWorkspaceId, { from: issueDay, to: issueDay, botId }),
    ).rejects.toMatchObject({ code: 'not_found' });
  });

  it('persists grouping corrections and requires review, approval, and a tenant-owned resource link', async () => {
    const initial = await service.groups(workspaceId, { from: issueDay, to: issueDay, botId });
    const unanswered = initial.groups.find(({ issueType }) => issueType === 'unanswered_question');
    const issue = unanswered?.examples[0];
    if (unanswered === undefined || issue === undefined)
      throw new Error('Expected unanswered group.');

    const moved = await service.moveIssue(
      workspaceId,
      unanswered.id,
      { sourceType: issue.sourceType, sourceId: issue.sourceId, newGroupLabel: 'Order status' },
      ownerId,
    );
    await service.renameGroup(workspaceId, moved.groupId, 'Shipping status', ownerId);
    await service.reviewGroup(
      workspaceId,
      moved.groupId,
      { note: 'Reviewed synthetic issue.' },
      ownerId,
    );
    const suggestion = await service.createSuggestion(
      workspaceId,
      moved.groupId,
      { kind: 'regression_case' },
      ownerId,
    );
    expect(suggestion.status).toBe('draft');

    await expect(
      service.linkSuggestion(
        workspaceId,
        suggestion.id,
        { resourceType: 'eval_case', resourceId: newId() },
        ownerId,
      ),
    ).rejects.toMatchObject({ code: 'conflict' });
    await service.decideSuggestion(workspaceId, suggestion.id, { decision: 'approve' }, ownerId);

    const datasets = await ds.query<{ id: string }[]>(
      `INSERT INTO eval_datasets (workspace_id, bot_id, name)
       VALUES ($1, $2, 'Reviewed support regressions') RETURNING id`,
      [workspaceId, botId],
    );
    const datasetId = datasets[0]?.id;
    if (datasetId === undefined)
      throw new Error('Expected evaluation dataset insert to return an id.');
    const cases = await ds.query<{ id: string }[]>(
      `INSERT INTO eval_cases
         (workspace_id, dataset_id, question, expected_answer, origin, origin_ref)
       VALUES ($1, $2, 'Where is my order?', 'Show the latest verified shipping status.',
               'feedback', $3) RETURNING id`,
      [workspaceId, datasetId, visitorMessageId],
    );
    const caseId = cases[0]?.id;
    if (caseId === undefined) throw new Error('Expected evaluation case insert to return an id.');
    const linked = await service.linkSuggestion(
      workspaceId,
      suggestion.id,
      { resourceType: 'eval_case', resourceId: caseId },
      ownerId,
    );
    expect(linked.status).toBe('linked');
    expect(linked.linkedResourceId).toBe(caseId);

    const procedureSuggestion = await service.createSuggestion(
      workspaceId,
      moved.groupId,
      { kind: 'procedure_edit' },
      ownerId,
    );
    await service.decideSuggestion(
      workspaceId,
      procedureSuggestion.id,
      { decision: 'approve' },
      ownerId,
    );
    const linkedProcedure = await service.linkSuggestion(
      workspaceId,
      procedureSuggestion.id,
      { resourceType: 'procedure_version', resourceId: procedureId, resourceVersion: 1 },
      ownerId,
    );
    expect(linkedProcedure.linkedResourceVersion).toBe(1);

    const knowledgeSources = await ds.query<{ id: string }[]>(
      `INSERT INTO knowledge_sources (workspace_id, bot_id, type, title)
       VALUES ($1, $2, 'text', 'Shipping status knowledge') RETURNING id`,
      [workspaceId, botId],
    );
    const knowledgeSourceId = knowledgeSources[0]?.id;
    if (knowledgeSourceId === undefined)
      throw new Error('Expected knowledge source insert to return an id.');
    const foreignKnowledgeSources = await ds.query<{ id: string }[]>(
      `INSERT INTO knowledge_sources (workspace_id, bot_id, type, title)
       VALUES ($1, $2, 'text', 'Foreign knowledge') RETURNING id`,
      [otherWorkspaceId, otherBotId],
    );
    const foreignKnowledgeSourceId = foreignKnowledgeSources[0]?.id;
    if (foreignKnowledgeSourceId === undefined)
      throw new Error('Expected foreign knowledge source id.');
    const knowledgeSuggestion = await service.createSuggestion(
      workspaceId,
      moved.groupId,
      { kind: 'knowledge_edit' },
      ownerId,
    );
    await service.decideSuggestion(
      workspaceId,
      knowledgeSuggestion.id,
      { decision: 'approve' },
      ownerId,
    );
    await expect(
      service.linkSuggestion(
        workspaceId,
        knowledgeSuggestion.id,
        { resourceType: 'knowledge_source', resourceId: foreignKnowledgeSourceId },
        ownerId,
      ),
    ).rejects.toMatchObject({ code: 'not_found' });
    const linkedKnowledge = await service.linkSuggestion(
      workspaceId,
      knowledgeSuggestion.id,
      { resourceType: 'knowledge_source', resourceId: knowledgeSourceId },
      ownerId,
    );
    expect(linkedKnowledge.status).toBe('linked');

    const later = await service.groups(workspaceId, { from: issueDay, to: issueDay, botId });
    const correctedGroup = later.groups.find(({ id }) => id === moved.groupId);
    expect(correctedGroup?.label).toBe('Shipping status');
    expect(correctedGroup?.reviewedAt).toBeTruthy();
    expect(
      correctedGroup?.suggestions.some(
        (item) => item.status === 'linked' && item.resourceId === caseId,
      ),
    ).toBe(true);
    expect(
      correctedGroup?.suggestions.some(
        (item) =>
          item.status === 'linked' && item.resourceId === procedureId && item.resourceVersion === 1,
      ),
    ).toBe(true);
    expect(
      correctedGroup?.suggestions.some(
        (item) => item.status === 'linked' && item.resourceId === knowledgeSourceId,
      ),
    ).toBe(true);

    await expect(
      service.renameGroup(otherWorkspaceId, moved.groupId, 'Foreign group edit', ownerId),
    ).rejects.toMatchObject({ code: 'not_found' });
  });
});
