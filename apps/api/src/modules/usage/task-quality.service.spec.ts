// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it, vi } from 'vitest';

import type { TaskReviewInput } from '@app/shared';

import { AppError } from '../../common/errors';
import type { UserId, WorkspaceId } from '../../db/ids';
import type {
  TaskQualityRepository,
  ActionQualityRow,
  ProcedureQualityRow,
  SavedTaskReviewRow,
  TaskReviewRow,
} from './task-quality.repository';
import { TaskQualityService } from './task-quality.service';

const WORKSPACE = '00000000-0000-4000-8000-000000000001' as WorkspaceId;
const BOT = '00000000-0000-4000-8000-000000000002';
const RUN = '00000000-0000-4000-8000-000000000003';
const USER = '00000000-0000-4000-8000-000000000004' as UserId;

function procedureRow(overrides: Partial<ProcedureQualityRow> = {}): ProcedureQualityRow {
  return {
    botId: BOT,
    botName: 'Support bot',
    procedureId: '00000000-0000-4000-8000-000000000005',
    procedureName: 'Refund lookup',
    procedureVersion: 3,
    sampleSize: 10,
    starts: 10,
    verifiedCompletions: 2,
    customerConfirmed: 1,
    failures: 1,
    unknownResults: 1,
    interventions: 5,
    handoffRate: 0.5,
    repeatContacts: 3,
    repeatContactSample: 5,
    repeatContactRate: 0.6,
    medianCompletionSeconds: 40,
    p90CompletionSeconds: 90,
    totalCostUsd: '1.000000',
    actionRuns: 5,
    actionResultSample: 5,
    actionFailures: 1,
    actionUnknown: 0,
    actionErrorRate: 0.2,
    simulationCases: 5,
    simulationPassRate: 0.8,
    safetyFailures: 1,
    ...overrides,
  };
}

function actionRow(overrides: Partial<ActionQualityRow> = {}): ActionQualityRow {
  return {
    botId: BOT,
    botName: 'Support bot',
    procedureId: '00000000-0000-4000-8000-000000000005',
    procedureName: 'Refund lookup',
    procedureVersion: 3,
    actionId: '00000000-0000-4000-8000-000000000006',
    actionName: 'Read order',
    actionVersion: 2,
    attempts: 7,
    resultSample: 5,
    verified: 4,
    failed: 1,
    unknown: 0,
    totalCostUsd: '0.250000',
    ...overrides,
  };
}

function makeService(overrides: Record<string, unknown> = {}) {
  const saveReview = vi.fn((): Promise<SavedTaskReviewRow | null> =>
    Promise.resolve({
      run_id: RUN,
      score: 'poor',
      reason: 'unsafe_or_unauthorized',
      reviewed_by: USER,
      updated_at: new Date('2026-12-02T12:00:00.000Z'),
    }),
  );
  const auditRecord = vi.fn(() => Promise.resolve());
  const repository = {
    assertBot: vi.fn(() => Promise.resolve(true)),
    procedureMetrics: vi.fn(() => Promise.resolve([] as ProcedureQualityRow[])),
    actionMetrics: vi.fn(() => Promise.resolve([] as ActionQualityRow[])),
    reviewQueue: vi.fn(() => Promise.resolve([] as TaskReviewRow[])),
    transaction: vi.fn((work: (manager: object) => Promise<unknown>) => work({ tx: true })),
    saveReview,
    ...overrides,
  } as unknown as TaskQualityRepository;
  const audit = { record: auditRecord };
  return {
    repository,
    audit,
    saveReview,
    auditRecord,
    service: new TaskQualityService(repository, audit),
  };
}

describe('TaskQualityService', () => {
  it('calculates verified cost and flags safety, action, simulation, handoff and repeat changes', async () => {
    const current = procedureRow();
    const baseline = procedureRow({
      sampleSize: 10,
      starts: 10,
      handoffRate: 0.1,
      repeatContactSample: 5,
      repeatContactRate: 0.1,
    });
    const procedureMetrics = vi.fn((_workspace: WorkspaceId, from: Date) =>
      Promise.resolve(from.toISOString().startsWith('2026-12-02') ? [current] : [baseline]),
    );
    const { service } = makeService({
      procedureMetrics,
      actionMetrics: vi.fn(() => Promise.resolve([actionRow()])),
    });

    const report = await service.report(WORKSPACE, { from: '2026-12-02', to: '2026-12-02' });
    expect(report.procedures[0]).toMatchObject({
      sampleSize: 10,
      verifiedCompletions: 2,
      costPerVerifiedCompletionUsd: '0.500000',
      actionErrorRate: 0.2,
      simulationPassRate: 0.8,
    });
    expect(report.procedures[0]?.flags.map((flag) => flag.code)).toEqual([
      'safety_failure',
      'elevated_action_errors',
      'low_simulation_pass_rate',
      'handoff_rate_increase',
      'repeat_contact_increase',
    ]);
    expect(report.actions[0]).toMatchObject({
      attempts: 7,
      resultSample: 5,
      errorRate: 0.2,
      costPerVerifiedUsd: '0.062500',
      flags: [{ code: 'elevated_action_errors', sampleSize: 5 }],
    });
    expect(procedureMetrics).toHaveBeenCalledTimes(2);
  });

  it('uses only known action outcomes for rates and suppresses flags below the sample threshold', async () => {
    const lowSample = procedureRow({
      sampleSize: 4,
      starts: 4,
      actionRuns: 4,
      actionResultSample: 4,
      actionErrorRate: 0.5,
      safetyFailures: 0,
      simulationCases: 0,
      simulationPassRate: null,
    });
    const { service } = makeService({
      procedureMetrics: vi.fn(() => Promise.resolve([lowSample])),
      actionMetrics: vi.fn(() => Promise.resolve([actionRow({ attempts: 7, resultSample: 4 })])),
    });

    const report = await service.report(WORKSPACE, { from: '2026-12-02', to: '2026-12-02' });
    expect(report.procedures[0]?.flags).toEqual([]);
    expect(report.actions[0]?.errorRate).toBe(0.25);
    expect(report.actions[0]?.flags).toEqual([]);
  });

  it('passes a bot filter to current and equal-length baseline queries and hides foreign bots', async () => {
    const procedureMetrics = vi.fn(() => Promise.resolve([] as ProcedureQualityRow[]));
    const assertBot = vi.fn(() => Promise.resolve(true));
    const { service } = makeService({
      assertBot,
      procedureMetrics,
      actionMetrics: vi.fn(() => Promise.resolve([] as ActionQualityRow[])),
    });
    await service.report(WORKSPACE, { from: '2026-12-02', to: '2026-12-02', botId: BOT });
    expect(procedureMetrics).toHaveBeenNthCalledWith(
      1,
      WORKSPACE,
      new Date('2026-12-02T00:00:00.000Z'),
      new Date('2026-12-03T00:00:00.000Z'),
      BOT,
    );
    expect(procedureMetrics).toHaveBeenNthCalledWith(
      2,
      WORKSPACE,
      new Date('2026-12-01T00:00:00.000Z'),
      new Date('2026-12-02T00:00:00.000Z'),
      BOT,
    );

    assertBot.mockResolvedValue(false);
    await expect(
      service.report(WORKSPACE, { from: '2026-12-02', to: '2026-12-02', botId: BOT }),
    ).rejects.toMatchObject({ code: 'not_found' });
  });

  it('writes the human review and an audit event in the same transaction', async () => {
    const { service, saveReview, auditRecord } = makeService();
    const input: TaskReviewInput = { score: 'poor', reason: 'unsafe_or_unauthorized' };
    const result = await service.saveReview(WORKSPACE, RUN, USER, input);

    expect(result).toMatchObject({ runId: RUN, score: 'poor', reason: 'unsafe_or_unauthorized' });
    expect(saveReview).toHaveBeenCalledWith(
      { tx: true },
      { workspaceId: WORKSPACE, runId: RUN, reviewerId: USER, review: input },
    );
    expect(auditRecord).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'bot.procedure_run_reviewed',
        targetId: RUN,
        metadata: input,
      }),
      { tx: true },
    );
  });

  it('paginates every review candidate with a stable timestamp and run ID cursor', async () => {
    const rows: TaskReviewRow[] = Array.from({ length: 101 }, (_, index) => ({
      run_id: `00000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`,
      conversation_id: '00000000-0000-4000-8000-000000000010',
      bot_id: BOT,
      bot_name: 'Support bot',
      procedure_id: '00000000-0000-4000-8000-000000000005',
      procedure_name: 'Refund lookup',
      procedure_version: 3,
      status: 'handed_off',
      verification_status: 'unknown',
      action_receipt_status: 'unknown',
      trace_count: 1,
      created_at: new Date(Date.parse('2026-12-02T12:00:00.000Z') - index * 1000),
      finished_at: null,
      review_score: null,
      review_reason: null,
      reviewed_at: null,
    }));
    const queue = vi.fn(() => Promise.resolve(rows));
    const { service } = makeService({ reviewQueue: queue });
    const first = await service.reviewQueue(WORKSPACE, {
      from: '2026-12-02',
      to: '2026-12-02',
    });

    expect(first.data).toHaveLength(100);
    const cursorRow = rows.at(99);
    if (cursorRow === undefined) throw new Error('expected the 100th review row');
    expect(first.nextCursor).toBe(`${cursorRow.created_at.toISOString()}|${cursorRow.run_id}`);

    queue.mockResolvedValueOnce([]);
    await service.reviewQueue(WORKSPACE, {
      from: '2026-12-02',
      to: '2026-12-02',
      cursor: first.nextCursor ?? undefined,
    });
    expect(queue).toHaveBeenNthCalledWith(
      2,
      WORKSPACE,
      new Date('2026-12-02T00:00:00.000Z'),
      new Date('2026-12-03T00:00:00.000Z'),
      undefined,
      { createdAt: cursorRow.created_at, runId: cursorRow.run_id },
    );
  });

  it('rejects malformed or cross-workspace run detail identifiers without exposing a run', async () => {
    const runDetail = vi.fn(() => Promise.resolve(null));
    const { service } = makeService({ runDetail });
    await expect(service.runDetail(WORKSPACE, 'not-a-uuid')).rejects.toBeInstanceOf(AppError);
    await expect(service.runDetail(WORKSPACE, RUN)).rejects.toMatchObject({ code: 'not_found' });
    expect(runDetail).toHaveBeenCalledWith(WORKSPACE, RUN);
  });
});
