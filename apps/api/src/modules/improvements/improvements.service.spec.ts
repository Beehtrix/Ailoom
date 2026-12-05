// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it, vi } from 'vitest';

import type { UserId, WorkspaceId } from '../../db/ids';
import type {
  ImprovementGroupRow,
  ImprovementIssueRow,
  ImprovementSuggestionRow,
} from './improvements.repository';
import { clusterImprovementIssues, ImprovementsService } from './improvements.service';

const WORKSPACE = '00000000-0000-4000-8000-000000000001' as WorkspaceId;
const BOT = '00000000-0000-4000-8000-000000000002';
const USER = '00000000-0000-4000-8000-000000000003' as UserId;
const GROUP = '00000000-0000-4000-8000-000000000004';
const SUGGESTION = '00000000-0000-4000-8000-000000000005';
const DAY = new Date('2026-12-01T10:00:00.000Z');

function issue(overrides: Partial<ImprovementIssueRow> = {}): ImprovementIssueRow {
  return {
    issue_type: 'unanswered_question',
    source_type: 'message',
    source_id: '00000000-0000-4000-8000-000000000010',
    conversation_id: '00000000-0000-4000-8000-000000000011',
    bot_id: BOT,
    bot_name: 'Support bot',
    text: 'Where is my order shipment status?',
    created_at: DAY,
    procedure_id: null,
    procedure_name: null,
    procedure_version: null,
    ...overrides,
  };
}

function suggestionRow(
  overrides: Partial<ImprovementSuggestionRow> = {},
): ImprovementSuggestionRow {
  return {
    id: SUGGESTION,
    group_id: GROUP,
    bot_id: BOT,
    kind: 'regression_case',
    title: 'Add a regression case for the reviewed support failure',
    detail: 'Draft only',
    status: 'draft',
    created_at: DAY,
    reviewed_at: null,
    reject_reason: null,
    linked_at: null,
    linked_resource_type: null,
    linked_resource_id: null,
    linked_resource_version: null,
    ...overrides,
  };
}

function makeService(overrides: Record<string, unknown> = {}) {
  const manager = { tx: true };
  const group: ImprovementGroupRow = {
    id: GROUP,
    bot_id: BOT,
    issue_type: 'unanswered_question',
    label: 'Related unanswered questions',
    custom_label: false,
    created_at: DAY,
    updated_at: DAY,
  };
  const repository = {
    transaction: vi.fn((work: (tx: object) => Promise<unknown>) => work(manager)),
    group: vi.fn(() => Promise.resolve(group)),
    hasGroupReview: vi.fn(() => Promise.resolve(true)),
    createSuggestion: vi.fn(() => Promise.resolve(suggestionRow())),
    suggestionForUpdate: vi.fn(() => Promise.resolve(suggestionRow())),
    setSuggestionDecision: vi.fn(() => Promise.resolve()),
    resourceExists: vi.fn(() => Promise.resolve(true)),
    linkSuggestion: vi.fn(() => Promise.resolve()),
    ...overrides,
  };
  const audit = { record: vi.fn(() => Promise.resolve()) };
  const clock = { now: () => new Date('2026-12-05T00:00:00.000Z') };
  return {
    repository,
    audit,
    service: new ImprovementsService(repository as never, clock, audit),
  };
}

describe('clusterImprovementIssues', () => {
  it('groups wording with support-domain synonyms deterministically', () => {
    const first = issue();
    const second = issue({
      source_id: '00000000-0000-4000-8000-000000000012',
      text: 'Can you show the shipment status for order 123?',
      created_at: new Date('2026-12-02T10:00:00.000Z'),
    });

    const groups = clusterImprovementIssues([second, first], []);

    expect(groups).toHaveLength(1);
    expect(groups[0]?.issues.map(({ source_id }) => source_id)).toEqual([
      first.source_id,
      second.source_id,
    ]);
    expect(groups[0]?.id).toMatch(/^[0-9a-f-]{36}$/u);
    expect(clusterImprovementIssues([first, second], [])[0]?.id).toBe(groups[0]?.id);
  });

  it('keeps bots, issue types, and procedure versions in separate semantic scopes', () => {
    const base = issue();
    const groups = clusterImprovementIssues(
      [
        base,
        issue({ source_id: '00000000-0000-4000-8000-000000000012', bot_id: 'other-bot' }),
        issue({
          source_id: '00000000-0000-4000-8000-000000000013',
          issue_type: 'customer_complaint',
        }),
        issue({
          source_id: '00000000-0000-4000-8000-000000000014',
          issue_type: 'procedure_failure',
          procedure_id: '00000000-0000-4000-8000-000000000015',
        }),
        issue({
          source_id: '00000000-0000-4000-8000-000000000016',
          issue_type: 'procedure_failure',
          procedure_id: '00000000-0000-4000-8000-000000000017',
        }),
      ],
      [],
    );

    expect(groups).toHaveLength(5);
  });

  it('keeps operator corrections in their persisted groups', () => {
    const first = issue();
    const moved = issue({ source_id: '00000000-0000-4000-8000-000000000012' });
    const assignment: ImprovementGroupRow = {
      id: GROUP,
      bot_id: BOT,
      issue_type: 'unanswered_question',
      label: 'Order tracking',
      custom_label: true,
      created_at: DAY,
      updated_at: DAY,
      source_type: moved.source_type,
      source_id: moved.source_id,
    };

    const groups = clusterImprovementIssues([first, moved], [assignment]);

    expect(groups[0]).toMatchObject({ id: GROUP, label: 'Order tracking', customLabel: true });
    expect(groups[0]?.issues).toEqual([moved]);
    expect(groups.flatMap((group) => group.issues)).toHaveLength(2);
  });
});

describe('ImprovementsService review gates', () => {
  it('refuses drafts until an agent reviews the issue group', async () => {
    const { service, repository } = makeService({
      hasGroupReview: vi.fn(() => Promise.resolve(false)),
    });

    await expect(
      service.createSuggestion(WORKSPACE, GROUP, { kind: 'regression_case' }, USER),
    ).rejects.toMatchObject({ code: 'conflict' });
    expect(repository.createSuggestion).not.toHaveBeenCalled();
  });

  it('creates a draft and records its audit event without changing live resources', async () => {
    const { service, repository, audit } = makeService();

    const created = await service.createSuggestion(
      WORKSPACE,
      GROUP,
      { kind: 'regression_case' },
      USER,
    );

    expect(created).toMatchObject({ status: 'draft', kind: 'regression_case' });
    expect(repository.createSuggestion).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: WORKSPACE,
        groupId: GROUP,
        kind: 'regression_case',
        title: 'Add a regression case for the reviewed support failure',
        manager: { tx: true },
      }),
    );
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'support.improvement_suggestion_drafted' }),
      { tx: true },
    );
  });

  it('requires an approved suggestion and an existing same-tenant regression case before linking', async () => {
    const repository = {
      suggestionForUpdate: vi
        .fn()
        .mockResolvedValueOnce(suggestionRow())
        .mockResolvedValueOnce(suggestionRow({ status: 'approved' })),
      resourceExists: vi.fn(() => Promise.resolve(false)),
      linkSuggestion: vi.fn(() => Promise.resolve()),
      transaction: vi.fn((work: (tx: object) => Promise<unknown>) => work({ tx: true })),
    };
    const { service } = makeService(repository);

    await expect(
      service.linkSuggestion(
        WORKSPACE,
        SUGGESTION,
        { resourceType: 'eval_case', resourceId: '00000000-0000-4000-8000-000000000006' },
        USER,
      ),
    ).rejects.toMatchObject({ code: 'conflict' });
    await expect(
      service.linkSuggestion(
        WORKSPACE,
        SUGGESTION,
        { resourceType: 'eval_case', resourceId: '00000000-0000-4000-8000-000000000006' },
        USER,
      ),
    ).rejects.toMatchObject({ code: 'not_found' });
    expect(repository.linkSuggestion).not.toHaveBeenCalled();
  });

  it('enforces the resource type associated with each suggestion kind', async () => {
    const { service } = makeService({
      suggestionForUpdate: vi.fn(() => Promise.resolve(suggestionRow({ status: 'approved' }))),
    });
    await expect(
      service.linkSuggestion(
        WORKSPACE,
        SUGGESTION,
        { resourceType: 'knowledge_source', resourceId: '00000000-0000-4000-8000-000000000006' },
        USER,
      ),
    ).rejects.toMatchObject({ code: 'validation_failed' });
  });
});
