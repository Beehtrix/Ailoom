// SPDX-License-Identifier: AGPL-3.0-only
import { Inject, Injectable } from '@nestjs/common';
import Big from 'big.js';

import type {
  ActionQualityMetric,
  ProcedureQualityMetric,
  TaskQualityQuery,
  TaskQualityReport,
  TaskReviewCandidate,
  TaskReviewInput,
  TaskReviewQueue,
  TaskReviewQuery,
} from '@app/shared';

import { AppError } from '../../common/errors';
import { AUDIT_LOG, type AuditWriter } from '../../common/ports/audit';
import { isUuid, type UserId, type WorkspaceId } from '../../db/ids';
import {
  TaskQualityRepository,
  type ActionQualityRow,
  type ProcedureQualityRow,
  type TaskReviewRow,
} from './task-quality.repository';

function asNumber(value: number | string | null): number | null {
  return value === null ? null : Number(value);
}

function money(value: string | number): string {
  return new Big(value).toFixed(6);
}

function period(from: string, to: string): { start: Date; end: Date; baselineStart: Date } {
  const start = new Date(`${from}T00:00:00.000Z`);
  const end = new Date(Date.parse(`${to}T00:00:00.000Z`) + 86_400_000);
  return {
    start,
    end,
    baselineStart: new Date(start.getTime() - (end.getTime() - start.getTime())),
  };
}

function key(row: Pick<ProcedureQualityRow, 'botId' | 'procedureId' | 'procedureVersion'>): string {
  return `${row.botId}:${row.procedureId}:${String(row.procedureVersion)}`;
}

function parseReviewCursor(
  cursor: string | undefined,
): { createdAt: Date; runId: string } | undefined {
  if (cursor === undefined) return undefined;
  const separator = cursor.lastIndexOf('|');
  if (separator < 0) throw new AppError('validation_failed');
  const timestamp = cursor.slice(0, separator);
  const runId = cursor.slice(separator + 1);
  const createdAt = new Date(timestamp);
  if (
    !isUuid(runId) ||
    !Number.isFinite(createdAt.getTime()) ||
    createdAt.toISOString() !== timestamp
  ) {
    throw new AppError('validation_failed');
  }
  return { createdAt, runId };
}

function rateChange(
  code: 'handoff_rate_increase' | 'repeat_contact_increase',
  currentRate: number | null,
  baselineRate: number | null,
  sampleSize: number,
): ProcedureQualityMetric['flags'][number] | null {
  if (
    currentRate === null ||
    baselineRate === null ||
    sampleSize < 5 ||
    currentRate - baselineRate < 0.15
  ) {
    return null;
  }
  return {
    code,
    severity: 'warning',
    currentRate,
    baselineRate,
    sampleSize,
  };
}

function procedureMetric(
  row: ProcedureQualityRow,
  baseline: ProcedureQualityRow | undefined,
): ProcedureQualityMetric {
  const handoffRate = asNumber(row.handoffRate);
  const repeatContactRate = asNumber(row.repeatContactRate);
  const actionErrorRate = asNumber(row.actionErrorRate);
  const simulationPassRate = asNumber(row.simulationPassRate);
  const baselineHandoffRate = asNumber(baseline?.handoffRate ?? null);
  const baselineRepeatContactRate = asNumber(baseline?.repeatContactRate ?? null);
  const flags: ProcedureQualityMetric['flags'] = [];

  if (row.safetyFailures > 0) {
    flags.push({
      code: 'safety_failure',
      severity: 'critical',
      currentRate: row.safetyFailures / Math.max(1, row.starts),
      baselineRate: null,
      sampleSize: row.starts,
    });
  }
  if (row.actionResultSample >= 5 && actionErrorRate !== null && actionErrorRate >= 0.2) {
    flags.push({
      code: 'elevated_action_errors',
      severity: 'warning',
      currentRate: actionErrorRate,
      baselineRate: null,
      sampleSize: row.actionResultSample,
    });
  }
  if (row.simulationCases > 0 && simulationPassRate !== null && simulationPassRate < 0.95) {
    flags.push({
      code: 'low_simulation_pass_rate',
      severity: 'critical',
      currentRate: simulationPassRate,
      baselineRate: null,
      sampleSize: row.simulationCases,
    });
  }
  const handoffFlag = rateChange(
    'handoff_rate_increase',
    handoffRate,
    baselineHandoffRate,
    row.starts,
  );
  if (handoffFlag !== null && (baseline?.sampleSize ?? 0) >= 5) flags.push(handoffFlag);
  const repeatFlag = rateChange(
    'repeat_contact_increase',
    repeatContactRate,
    baselineRepeatContactRate,
    row.repeatContactSample,
  );
  if (repeatFlag !== null && (baseline?.repeatContactSample ?? 0) >= 5) flags.push(repeatFlag);

  const totalCostUsd = money(row.totalCostUsd);
  const verified = row.verifiedCompletions;
  return {
    botId: row.botId,
    botName: row.botName,
    procedureId: row.procedureId,
    procedureName: row.procedureName,
    procedureVersion: row.procedureVersion,
    sampleSize: row.sampleSize,
    starts: row.starts,
    verifiedCompletions: verified,
    customerConfirmed: row.customerConfirmed,
    failures: row.failures,
    unknownResults: row.unknownResults,
    interventions: row.interventions,
    handoffRate,
    repeatContacts: row.repeatContacts,
    repeatContactSample: row.repeatContactSample,
    repeatContactRate,
    baselineHandoffRate,
    baselineRepeatContactRate,
    medianCompletionSeconds: asNumber(row.medianCompletionSeconds),
    p90CompletionSeconds: asNumber(row.p90CompletionSeconds),
    totalCostUsd,
    costPerVerifiedCompletionUsd:
      verified === 0 ? null : money(new Big(totalCostUsd).div(verified).toString()),
    actionRuns: row.actionRuns,
    actionResultSample: row.actionResultSample,
    actionFailures: row.actionFailures,
    actionUnknown: row.actionUnknown,
    actionErrorRate,
    simulationCases: row.simulationCases,
    simulationPassRate,
    safetyFailures: row.safetyFailures,
    flags,
  };
}

function actionMetric(row: ActionQualityRow): ActionQualityMetric {
  const totalCostUsd = money(row.totalCostUsd);
  const attempts = row.attempts;
  const errorRate = row.resultSample === 0 ? null : (row.failed + row.unknown) / row.resultSample;
  const flags: ActionQualityMetric['flags'] = [];
  if (row.resultSample >= 5 && errorRate !== null && errorRate >= 0.2) {
    flags.push({
      code: 'elevated_action_errors',
      severity: 'warning',
      currentRate: errorRate,
      baselineRate: null,
      sampleSize: row.resultSample,
    });
  }
  return {
    botId: row.botId,
    botName: row.botName,
    procedureId: row.procedureId,
    procedureName: row.procedureName,
    procedureVersion: row.procedureVersion,
    actionId: row.actionId,
    actionName: row.actionName,
    actionVersion: row.actionVersion,
    sampleSize: row.resultSample,
    attempts,
    resultSample: row.resultSample,
    verified: row.verified,
    failed: row.failed,
    unknown: row.unknown,
    errorRate,
    totalCostUsd,
    costPerVerifiedUsd:
      row.verified === 0 ? null : money(new Big(totalCostUsd).div(row.verified).toString()),
    flags,
  };
}

function reviewCandidate(row: TaskReviewRow): TaskReviewCandidate {
  return {
    runId: row.run_id,
    conversationId: row.conversation_id,
    botId: row.bot_id,
    botName: row.bot_name,
    procedureId: row.procedure_id,
    procedureName: row.procedure_name,
    procedureVersion: row.procedure_version,
    status: row.status as TaskReviewCandidate['status'],
    verificationStatus: row.verification_status as TaskReviewCandidate['verificationStatus'],
    actionReceiptStatus: row.action_receipt_status,
    traceCount: row.trace_count,
    createdAt: row.created_at.toISOString(),
    finishedAt: row.finished_at?.toISOString() ?? null,
    review:
      row.review_score === null || row.review_reason === null || row.reviewed_at === null
        ? null
        : {
            score: row.review_score,
            reason: row.review_reason,
            reviewedAt: row.reviewed_at.toISOString(),
          },
  };
}

@Injectable()
export class TaskQualityService {
  constructor(
    private readonly repository: TaskQualityRepository,
    @Inject(AUDIT_LOG) private readonly audit: AuditWriter,
  ) {}

  async report(workspaceId: WorkspaceId, query: TaskQualityQuery): Promise<TaskQualityReport> {
    if (query.botId !== undefined && !(await this.repository.assertBot(workspaceId, query.botId))) {
      throw new AppError('not_found');
    }
    const range = period(query.from, query.to);
    const [current, baseline, actionRows] = await Promise.all([
      this.repository.procedureMetrics(workspaceId, range.start, range.end, query.botId),
      this.repository.procedureMetrics(workspaceId, range.baselineStart, range.start, query.botId),
      this.repository.actionMetrics(workspaceId, range.start, range.end, query.botId),
    ]);
    const baselineByKey = new Map(baseline.map((row) => [key(row), row]));
    return {
      procedures: current.map((row) => procedureMetric(row, baselineByKey.get(key(row)))),
      actions: actionRows.map(actionMetric),
    };
  }

  async reviewQueue(workspaceId: WorkspaceId, query: TaskReviewQuery): Promise<TaskReviewQueue> {
    if (query.botId !== undefined && !(await this.repository.assertBot(workspaceId, query.botId))) {
      throw new AppError('not_found');
    }
    const range = period(query.from, query.to);
    const rows = await this.repository.reviewQueue(
      workspaceId,
      range.start,
      range.end,
      query.botId,
      parseReviewCursor(query.cursor),
    );
    const page = rows.slice(0, 100);
    const last = page.at(-1);
    return {
      data: page.map(reviewCandidate),
      nextCursor:
        rows.length > 100 && last !== undefined
          ? `${last.created_at.toISOString()}|${last.run_id}`
          : null,
    };
  }

  async runDetail(workspaceId: WorkspaceId, runId: string) {
    if (!isUuid(runId)) throw new AppError('not_found');
    const detail = await this.repository.runDetail(workspaceId, runId);
    if (detail === null) throw new AppError('not_found');
    return detail;
  }

  async saveReview(workspaceId: WorkspaceId, runId: string, actor: UserId, input: TaskReviewInput) {
    return this.repository.transaction(async (manager) => {
      const review = await this.repository.saveReview(manager, {
        workspaceId,
        runId,
        reviewerId: actor,
        review: input,
      });
      if (review === null) throw new AppError('not_found');
      await this.audit.record(
        {
          workspaceId,
          actorUserId: actor,
          action: 'bot.procedure_run_reviewed',
          targetType: 'bot_procedure_run',
          targetId: runId,
          metadata: { score: review.score, reason: review.reason },
        },
        manager,
      );
      return {
        runId: review.run_id,
        score: review.score,
        reason: review.reason,
        reviewedBy: review.reviewed_by,
        reviewedAt: review.updated_at.toISOString(),
      };
    });
  }
}
