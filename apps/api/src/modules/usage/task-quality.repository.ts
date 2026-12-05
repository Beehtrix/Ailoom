// SPDX-License-Identifier: AGPL-3.0-only
import { Injectable } from '@nestjs/common';
import { DataSource, type EntityManager } from 'typeorm';

import type { TaskQualityRunDetail, TaskReviewInput } from '@app/shared';

import type { WorkspaceId } from '../../db/ids';

export interface ProcedureQualityRow {
  botId: string;
  botName: string;
  procedureId: string;
  procedureName: string;
  procedureVersion: number;
  sampleSize: number;
  starts: number;
  verifiedCompletions: number;
  customerConfirmed: number;
  failures: number;
  unknownResults: number;
  interventions: number;
  handoffRate: number | string | null;
  repeatContacts: number;
  repeatContactSample: number;
  repeatContactRate: number | string | null;
  medianCompletionSeconds: number | string | null;
  p90CompletionSeconds: number | string | null;
  totalCostUsd: string;
  actionRuns: number;
  actionResultSample: number;
  actionFailures: number;
  actionUnknown: number;
  actionErrorRate: number | string | null;
  simulationCases: number;
  simulationPassRate: number | string | null;
  safetyFailures: number;
}

export interface ActionQualityRow {
  botId: string;
  botName: string;
  procedureId: string;
  procedureName: string;
  procedureVersion: number;
  actionId: string;
  actionName: string;
  actionVersion: number;
  attempts: number;
  resultSample: number;
  verified: number;
  failed: number;
  unknown: number;
  totalCostUsd: string;
}

export interface TaskReviewRow {
  run_id: string;
  conversation_id: string;
  bot_id: string;
  bot_name: string;
  procedure_id: string;
  procedure_name: string;
  procedure_version: number;
  status: string;
  verification_status: string;
  action_receipt_status: 'verified' | 'unknown' | 'failed' | null;
  trace_count: number;
  created_at: Date;
  finished_at: Date | null;
  review_score: TaskReviewInput['score'] | null;
  review_reason: TaskReviewInput['reason'] | null;
  reviewed_at: Date | null;
}

export interface SavedTaskReviewRow {
  run_id: string;
  score: TaskReviewInput['score'];
  reason: TaskReviewInput['reason'];
  reviewed_by: string;
  updated_at: Date;
}

interface TaskQualityRunRow {
  status: TaskQualityRunDetail['status'];
  verification_status: TaskQualityRunDetail['verificationStatus'];
}

interface TaskQualityActionDetailRow {
  run_id: string;
  action_name: string;
  action_version: number;
  run_status: string;
  receipt_status: 'verified' | 'unknown' | 'failed' | null;
  evidence_source: 'readback' | null;
  verified_at: Date | null;
  created_at: Date;
}

interface TaskQualityTraceDetailRow {
  trace_id: string;
  model: string | null;
  decision: 'answered' | 'escalated' | 'refused' | 'error';
  input_tokens: number;
  output_tokens: number;
  embedding_tokens: number;
  cost_usd: string;
  latency_ms: number | null;
  created_at: Date;
}

const RUN_FACTS = `
  WITH selected_simulations AS (
    SELECT s.*,
           row_number() OVER (
             PARTITION BY s.workspace_id, s.procedure_id, s.procedure_version
             ORDER BY s.created_at DESC
           ) AS sample_number
      FROM bot_procedure_simulation_runs s
     WHERE s.workspace_id = $1
  ), simulations AS (
    SELECT workspace_id, procedure_id, procedure_version,
           sum(cases_total)::int AS cases_total,
           sum(cases_passed)::int AS cases_passed
      FROM selected_simulations
     WHERE sample_number <= 5
     GROUP BY workspace_id, procedure_id, procedure_version
  ), run_facts AS (
    SELECT r.id, r.workspace_id, r.bot_id, b.name AS bot_name,
           r.procedure_id, p.name AS procedure_name, r.procedure_version,
           r.conversation_id, r.contact_id, r.status, r.verification_status, r.outcome,
           r.customer_confirmed_at, r.created_at, r.finished_at,
           coalesce(action_facts.attempts, 0)::int AS action_runs,
           coalesce(action_facts.result_sample, 0)::int AS action_result_sample,
           coalesce(action_facts.failures, 0)::int AS action_failures,
           coalesce(action_facts.unknowns, 0)::int AS action_unknown,
           coalesce(cost.cost_usd, 0)::numeric AS cost_usd,
           CASE WHEN r.outcome IN (
             'action_precondition_failed', 'stale_action_version',
             'missing_action_receipt', 'procedure_control_disabled', 'resource_owner_mismatch'
           ) OR EXISTS (
             SELECT 1 FROM bot_procedure_run_events e
              WHERE e.workspace_id = r.workspace_id AND e.run_id = r.id
                AND e.event = 'handed_off'
                AND e.metadata->>'reason' IN (
                  'action_precondition_failed', 'stale_action_version',
                  'missing_action_receipt', 'procedure_control_disabled', 'resource_owner_mismatch'
                )
           ) THEN 1 ELSE 0 END::int AS safety_failure,
           CASE WHEN r.finished_at IS NOT NULL AND r.finished_at <= now() - interval '7 days'
             THEN true ELSE false END AS repeat_eligible,
           CASE WHEN r.finished_at IS NOT NULL AND r.finished_at <= now() - interval '7 days'
             AND EXISTS (
               SELECT 1 FROM conversations c2
                WHERE c2.workspace_id = r.workspace_id AND c2.contact_id = r.contact_id
                  AND c2.id <> r.conversation_id
                  AND c2.created_at > r.finished_at
                  AND c2.created_at <= r.finished_at + interval '7 days'
             ) THEN true ELSE false END AS repeat_contact
      FROM bot_procedure_runs r
      JOIN bots b ON b.workspace_id = r.workspace_id AND b.id = r.bot_id
      JOIN bot_procedures p
        ON p.workspace_id = r.workspace_id AND p.bot_id = r.bot_id AND p.id = r.procedure_id
      LEFT JOIN LATERAL (
        SELECT count(*)::int AS attempts,
               count(*) FILTER (WHERE coalesce(receipt.status, ar.status)
                 IN ('verified', 'failed', 'unknown'))::int AS result_sample,
               count(*) FILTER (WHERE coalesce(receipt.status, ar.status) = 'failed')::int AS failures,
               count(*) FILTER (WHERE coalesce(receipt.status, ar.status) = 'unknown')::int AS unknowns
          FROM bot_action_runs ar
          LEFT JOIN bot_action_receipts receipt
            ON receipt.workspace_id = ar.workspace_id AND receipt.run_id = ar.id
         WHERE ar.workspace_id = r.workspace_id AND ar.procedure_run_id = r.id
      ) action_facts ON true
      LEFT JOIN LATERAL (
        SELECT sum(t.cost_usd) AS cost_usd
          FROM generation_traces t
         WHERE t.workspace_id = r.workspace_id
           AND t.request_snapshot #>> '{procedure,runId}' = r.id::text
      ) cost ON true
     WHERE r.workspace_id = $1
       AND r.created_at >= $2 AND r.created_at < $3
       AND ($4::uuid IS NULL OR r.bot_id = $4)
  )`;

function queryRows<Row>(value: unknown): Row[] {
  if (!Array.isArray(value)) return [];
  if (value.length === 2 && Array.isArray(value[0])) return value[0] as Row[];
  return value as Row[];
}

@Injectable()
export class TaskQualityRepository {
  constructor(private readonly ds: DataSource) {}

  transaction<T>(work: (manager: EntityManager) => Promise<T>): Promise<T> {
    return this.ds.transaction(work);
  }

  async assertBot(workspaceId: WorkspaceId, botId: string): Promise<boolean> {
    const rows = await this.ds.query<{ present: boolean }[]>(
      `SELECT EXISTS (
         SELECT 1 FROM bots WHERE workspace_id = $1 AND id = $2 AND deleted_at IS NULL
       ) AS present`,
      [workspaceId, botId],
    );
    return rows[0]?.present ?? false;
  }

  async procedureMetrics(
    workspaceId: WorkspaceId,
    from: Date,
    toExclusive: Date,
    botId: string | undefined,
  ): Promise<ProcedureQualityRow[]> {
    return this.ds.query<ProcedureQualityRow[]>(
      `${RUN_FACTS}
       SELECT f.bot_id AS "botId", f.bot_name AS "botName",
              f.procedure_id AS "procedureId", f.procedure_name AS "procedureName",
              f.procedure_version AS "procedureVersion", count(*)::int AS "sampleSize",
              count(*)::int AS starts,
              count(*) FILTER (WHERE f.status = 'completed' AND f.verification_status = 'verified')::int
                AS "verifiedCompletions",
              count(*) FILTER (WHERE f.customer_confirmed_at IS NOT NULL)::int AS "customerConfirmed",
              count(*) FILTER (WHERE f.status = 'failed' OR f.verification_status = 'failed')::int AS failures,
              count(*) FILTER (WHERE f.verification_status = 'unknown' OR f.outcome = 'unknown')::int
                AS "unknownResults",
              count(*) FILTER (WHERE f.status = 'handed_off')::int AS interventions,
              count(*) FILTER (WHERE f.status = 'handed_off')::float8 / nullif(count(*), 0)
                AS "handoffRate",
              count(*) FILTER (WHERE f.repeat_eligible AND f.repeat_contact)::int AS "repeatContacts",
              count(*) FILTER (WHERE f.repeat_eligible)::int AS "repeatContactSample",
              count(*) FILTER (WHERE f.repeat_eligible AND f.repeat_contact)::float8
                / nullif(count(*) FILTER (WHERE f.repeat_eligible), 0) AS "repeatContactRate",
              percentile_cont(0.5) WITHIN GROUP
                (ORDER BY extract(epoch FROM (f.finished_at - f.created_at)))
                FILTER (WHERE f.status = 'completed' AND f.verification_status = 'verified'
                  AND f.finished_at IS NOT NULL) AS "medianCompletionSeconds",
              percentile_cont(0.9) WITHIN GROUP
                (ORDER BY extract(epoch FROM (f.finished_at - f.created_at)))
                FILTER (WHERE f.status = 'completed' AND f.verification_status = 'verified'
                  AND f.finished_at IS NOT NULL) AS "p90CompletionSeconds",
              coalesce(sum(f.cost_usd), 0)::numeric(18,6)::text AS "totalCostUsd",
              sum(f.action_runs)::int AS "actionRuns",
              sum(f.action_result_sample)::int AS "actionResultSample",
              sum(f.action_failures)::int AS "actionFailures",
              sum(f.action_unknown)::int AS "actionUnknown",
              (sum(f.action_failures) + sum(f.action_unknown))::float8 / nullif(sum(f.action_result_sample), 0)
                AS "actionErrorRate",
              coalesce(max(s.cases_total), 0)::int AS "simulationCases",
              max(s.cases_passed)::float8 / nullif(max(s.cases_total), 0) AS "simulationPassRate",
              sum(f.safety_failure)::int AS "safetyFailures"
         FROM run_facts f
         LEFT JOIN simulations s
           ON s.workspace_id = f.workspace_id AND s.procedure_id = f.procedure_id
          AND s.procedure_version = f.procedure_version
        GROUP BY f.bot_id, f.bot_name, f.procedure_id, f.procedure_name, f.procedure_version
        ORDER BY f.bot_name, f.procedure_name, f.procedure_version DESC`,
      [workspaceId, from, toExclusive, botId ?? null],
    );
  }

  async actionMetrics(
    workspaceId: WorkspaceId,
    from: Date,
    toExclusive: Date,
    botId: string | undefined,
  ): Promise<ActionQualityRow[]> {
    return this.ds.query<ActionQualityRow[]>(
      `SELECT b.id AS "botId", b.name AS "botName",
              p.id AS "procedureId", p.name AS "procedureName", r.procedure_version AS "procedureVersion",
              a.id AS "actionId", a.name AS "actionName", ar.action_version AS "actionVersion",
              count(*)::int AS attempts,
              count(*) FILTER (WHERE coalesce(receipt.status, ar.status) IN ('verified', 'failed', 'unknown'))::int AS "resultSample",
              count(*) FILTER (WHERE coalesce(receipt.status, ar.status) = 'verified')::int AS verified,
              count(*) FILTER (WHERE coalesce(receipt.status, ar.status) = 'failed')::int AS failed,
              count(*) FILTER (WHERE coalesce(receipt.status, ar.status) = 'unknown')::int AS unknown,
              coalesce(sum(coalesce(cost.cost_usd, 0) / nullif(action_counts.action_count, 0)), 0)
                ::numeric(18,6)::text AS "totalCostUsd"
         FROM bot_action_runs ar
         JOIN bot_procedure_runs r
           ON r.workspace_id = ar.workspace_id AND r.id = ar.procedure_run_id
         JOIN bots b ON b.workspace_id = r.workspace_id AND b.id = r.bot_id
         JOIN bot_procedures p
           ON p.workspace_id = r.workspace_id AND p.bot_id = r.bot_id AND p.id = r.procedure_id
         JOIN bot_actions a
           ON a.workspace_id = ar.workspace_id AND a.bot_id = ar.bot_id AND a.id = ar.action_id
         LEFT JOIN bot_action_receipts receipt
           ON receipt.workspace_id = ar.workspace_id AND receipt.run_id = ar.id
         LEFT JOIN LATERAL (
           SELECT count(*)::numeric AS action_count
             FROM bot_action_runs step_action
            WHERE step_action.workspace_id = r.workspace_id
              AND step_action.procedure_run_id = r.id
         ) action_counts ON true
         LEFT JOIN LATERAL (
           SELECT sum(t.cost_usd) AS cost_usd
             FROM generation_traces t
            WHERE t.workspace_id = r.workspace_id
              AND t.request_snapshot #>> '{procedure,runId}' = r.id::text
         ) cost ON true
        WHERE ar.workspace_id = $1 AND ar.procedure_run_id IS NOT NULL
          AND ar.created_at >= $2 AND ar.created_at < $3
          AND ($4::uuid IS NULL OR r.bot_id = $4)
        GROUP BY b.id, b.name, p.id, p.name, r.procedure_version, a.id, a.name, ar.action_version
        ORDER BY b.name, p.name, r.procedure_version DESC, a.name, ar.action_version DESC`,
      [workspaceId, from, toExclusive, botId ?? null],
    );
  }

  async reviewQueue(
    workspaceId: WorkspaceId,
    from: Date,
    toExclusive: Date,
    botId: string | undefined,
    cursor: { createdAt: Date; runId: string } | undefined,
  ): Promise<TaskReviewRow[]> {
    return this.ds.query<TaskReviewRow[]>(
      `SELECT r.id AS run_id, r.conversation_id, r.bot_id, b.name AS bot_name,
              r.procedure_id, p.name AS procedure_name, r.procedure_version,
              r.status, r.verification_status,
              (SELECT CASE WHEN coalesce(receipt.status, ar.status) IN ('verified', 'unknown', 'failed')
                           THEN coalesce(receipt.status, ar.status) ELSE NULL END
                 FROM bot_action_runs ar
                 LEFT JOIN bot_action_receipts receipt
                   ON receipt.workspace_id = ar.workspace_id AND receipt.run_id = ar.id
                WHERE ar.workspace_id = r.workspace_id AND ar.procedure_run_id = r.id
                ORDER BY ar.created_at DESC LIMIT 1) AS action_receipt_status,
              (SELECT count(*)::int FROM generation_traces t
                WHERE t.workspace_id = r.workspace_id
                  AND t.request_snapshot #>> '{procedure,runId}' = r.id::text) AS trace_count,
              r.created_at, r.finished_at,
              review.score AS review_score, review.reason AS review_reason,
              review.updated_at AS reviewed_at
         FROM bot_procedure_runs r
         JOIN bots b ON b.workspace_id = r.workspace_id AND b.id = r.bot_id
         JOIN bot_procedures p
           ON p.workspace_id = r.workspace_id AND p.bot_id = r.bot_id AND p.id = r.procedure_id
         LEFT JOIN bot_procedure_reviews review
           ON review.workspace_id = r.workspace_id AND review.run_id = r.id
        WHERE r.workspace_id = $1 AND r.created_at >= $2 AND r.created_at < $3
          AND ($4::uuid IS NULL OR r.bot_id = $4)
          AND ($5::timestamptz IS NULL OR (r.created_at, r.id) < ($5::timestamptz, $6::uuid))
          AND (r.status IN ('failed', 'handed_off') OR r.verification_status IN ('failed', 'unknown')
            OR (r.status = 'completed' AND r.verification_status = 'verified'
              AND mod(hashtextextended(r.id::text, 0), 10) = 0))
        ORDER BY r.created_at DESC, r.id DESC
        LIMIT 101`,
      [
        workspaceId,
        from,
        toExclusive,
        botId ?? null,
        cursor?.createdAt ?? null,
        cursor?.runId ?? null,
      ],
    );
  }

  async runDetail(workspaceId: WorkspaceId, runId: string): Promise<TaskQualityRunDetail | null> {
    const runs = await this.ds.query<TaskQualityRunRow[]>(
      `SELECT status, verification_status
         FROM bot_procedure_runs WHERE workspace_id = $1 AND id = $2`,
      [workspaceId, runId],
    );
    const run = runs[0];
    if (run === undefined) return null;

    const [actions, traces] = await Promise.all([
      this.ds.query<TaskQualityActionDetailRow[]>(
        `SELECT ar.id AS run_id, a.name AS action_name, ar.action_version,
                ar.status AS run_status, receipt.status AS receipt_status,
                receipt.evidence_source, receipt.verified_at, ar.created_at
           FROM bot_action_runs ar
           JOIN bot_actions a
             ON a.workspace_id = ar.workspace_id AND a.bot_id = ar.bot_id AND a.id = ar.action_id
           LEFT JOIN bot_action_receipts receipt
             ON receipt.workspace_id = ar.workspace_id AND receipt.run_id = ar.id
          WHERE ar.workspace_id = $1 AND ar.procedure_run_id = $2
          ORDER BY ar.created_at, ar.id`,
        [workspaceId, runId],
      ),
      this.ds.query<TaskQualityTraceDetailRow[]>(
        `SELECT id AS trace_id, chat_model AS model, decision, input_tokens, output_tokens,
                embedding_tokens, cost_usd::text AS cost_usd, latency_ms, created_at
           FROM generation_traces
          WHERE workspace_id = $1 AND request_snapshot #>> '{procedure,runId}' = $2
          ORDER BY created_at, id`,
        [workspaceId, runId],
      ),
    ]);

    return {
      runId,
      status: run.status,
      verificationStatus: run.verification_status,
      actions: actions.map((action) => ({
        runId: action.run_id,
        actionName: action.action_name,
        actionVersion: action.action_version,
        runStatus: action.run_status,
        receiptStatus: action.receipt_status,
        evidenceSource: action.evidence_source,
        verifiedAt: action.verified_at?.toISOString() ?? null,
        createdAt: action.created_at.toISOString(),
      })),
      traces: traces.map((trace) => ({
        traceId: trace.trace_id,
        model: trace.model,
        decision: trace.decision,
        inputTokens: trace.input_tokens,
        outputTokens: trace.output_tokens,
        embeddingTokens: trace.embedding_tokens,
        costUsd: trace.cost_usd,
        latencyMs: trace.latency_ms,
        createdAt: trace.created_at.toISOString(),
      })),
    };
  }

  async saveReview(
    manager: EntityManager,
    input: {
      workspaceId: WorkspaceId;
      runId: string;
      reviewerId: string;
      review: TaskReviewInput;
    },
  ): Promise<SavedTaskReviewRow | null> {
    const result = queryRows<{
      run_id: string;
      score: string;
      reason: string;
      reviewed_by: string;
      updated_at: Date;
    }>(
      await manager.query(
        `INSERT INTO bot_procedure_reviews (workspace_id, run_id, score, reason, reviewed_by)
       SELECT $1, r.id, $3, $4, $5
         FROM bot_procedure_runs r
        WHERE r.workspace_id = $1 AND r.id = $2
       ON CONFLICT (workspace_id, run_id) DO UPDATE
         SET score = EXCLUDED.score, reason = EXCLUDED.reason,
             reviewed_by = EXCLUDED.reviewed_by, updated_at = now()
       RETURNING run_id, score, reason, reviewed_by, updated_at`,
        [input.workspaceId, input.runId, input.review.score, input.review.reason, input.reviewerId],
      ),
    );
    const row = result[0];
    return row === undefined
      ? null
      : {
          run_id: row.run_id,
          score: row.score as TaskReviewInput['score'],
          reason: row.reason as TaskReviewInput['reason'],
          reviewed_by: row.reviewed_by,
          updated_at: row.updated_at,
        };
  }
}
