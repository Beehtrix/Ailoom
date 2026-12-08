// SPDX-License-Identifier: MIT
import { z } from 'zod';

import { usageQuerySchema } from './reports.js';

/** Outcomes are intentionally bounded more tightly than the general usage report. */
export const outcomesQuerySchema = usageQuerySchema.refine(
  (query) =>
    (Date.parse(`${query.to}T00:00:00Z`) - Date.parse(`${query.from}T00:00:00Z`)) / 86_400_000 +
      1 <=
    92,
  { message: 'The range may be at most 92 days.', path: ['to'] },
);

export const outcomeDaySchema = z.object({
  day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  conversations: z.number().int(),
  aiResolved: z.number().int(),
  handedOff: z.number().int(),
});

export const outcomesDtoSchema = z.object({
  conversations: z.number().int(),
  pending: z.number().int(),
  handoffRate: z.number().nullable(),
  aiResolutionRate: z.number().nullable(),
  aiResolved: z.number().int(),
  handedOff: z.number().int(),
  firstHumanResponse: z.object({
    medianSeconds: z.number().nullable(),
    p90Seconds: z.number().nullable(),
    unanswered: z.number().int(),
  }),
  resolutionTime: z.object({
    medianSeconds: z.number().nullable(),
    p90Seconds: z.number().nullable(),
  }),
  csat: z.object({
    satisfiedRate: z.number().nullable(),
    averageScore: z.number().nullable(),
    responseRate: z.number().nullable(),
    ratings: z.number().int(),
  }),
  costPerResolvedUsd: z.string().nullable(),
  daily: z.array(outcomeDaySchema),
  tags: z.array(z.object({ tag: z.string(), conversations: z.number().int().nonnegative() })),
});

export type OutcomesQuery = z.infer<typeof outcomesQuerySchema>;
export type OutcomeDay = z.infer<typeof outcomeDaySchema>;
export type OutcomesDto = z.infer<typeof outcomesDtoSchema>;

export const taskReviewQuerySchema = outcomesQuerySchema.extend({
  cursor: z.string().max(128).optional(),
});

export const TASK_QUALITY_FLAG_CODES = [
  'safety_failure',
  'elevated_action_errors',
  'low_simulation_pass_rate',
  'handoff_rate_increase',
  'repeat_contact_increase',
] as const;

export const taskQualityFlagSchema = z.object({
  code: z.enum(TASK_QUALITY_FLAG_CODES),
  severity: z.enum(['warning', 'critical']),
  currentRate: z.number().nullable(),
  baselineRate: z.number().nullable(),
  sampleSize: z.number().int().nonnegative(),
});

const taskQualityDimensions = {
  botId: z.string(),
  botName: z.string(),
  procedureId: z.string(),
  procedureName: z.string(),
  procedureVersion: z.number().int().positive(),
};

export const procedureQualityMetricSchema = z.object({
  ...taskQualityDimensions,
  sampleSize: z.number().int().nonnegative(),
  starts: z.number().int().nonnegative(),
  verifiedCompletions: z.number().int().nonnegative(),
  customerConfirmed: z.number().int().nonnegative(),
  failures: z.number().int().nonnegative(),
  unknownResults: z.number().int().nonnegative(),
  interventions: z.number().int().nonnegative(),
  handoffRate: z.number().nullable(),
  repeatContacts: z.number().int().nonnegative(),
  repeatContactSample: z.number().int().nonnegative(),
  repeatContactRate: z.number().nullable(),
  baselineHandoffRate: z.number().nullable(),
  baselineRepeatContactRate: z.number().nullable(),
  medianCompletionSeconds: z.number().nullable(),
  p90CompletionSeconds: z.number().nullable(),
  totalCostUsd: z.string(),
  costPerVerifiedCompletionUsd: z.string().nullable(),
  actionRuns: z.number().int().nonnegative(),
  actionResultSample: z.number().int().nonnegative(),
  actionFailures: z.number().int().nonnegative(),
  actionUnknown: z.number().int().nonnegative(),
  actionErrorRate: z.number().nullable(),
  simulationCases: z.number().int().nonnegative(),
  simulationPassRate: z.number().nullable(),
  safetyFailures: z.number().int().nonnegative(),
  flags: z.array(taskQualityFlagSchema),
});

export const actionQualityMetricSchema = z.object({
  ...taskQualityDimensions,
  actionId: z.string(),
  actionName: z.string(),
  actionVersion: z.number().int().positive(),
  sampleSize: z.number().int().nonnegative(),
  attempts: z.number().int().nonnegative(),
  resultSample: z.number().int().nonnegative(),
  verified: z.number().int().nonnegative(),
  failed: z.number().int().nonnegative(),
  unknown: z.number().int().nonnegative(),
  errorRate: z.number().nullable(),
  totalCostUsd: z.string(),
  costPerVerifiedUsd: z.string().nullable(),
  flags: z.array(taskQualityFlagSchema),
});

export const taskQualityReportSchema = z.object({
  procedures: z.array(procedureQualityMetricSchema),
  actions: z.array(actionQualityMetricSchema),
});

export const taskReviewScoreSchema = z.enum(['good', 'mixed', 'poor']);
export const taskReviewReasonSchema = z.enum([
  'correct_result',
  'incomplete_result',
  'incorrect_result',
  'unsafe_or_unauthorized',
  'handoff_needed',
  'other',
]);

export const taskReviewInputSchema = z.object({
  score: taskReviewScoreSchema,
  reason: taskReviewReasonSchema,
});

export const taskReviewCandidateSchema = z.object({
  runId: z.string(),
  conversationId: z.string(),
  botId: z.string(),
  botName: z.string(),
  procedureId: z.string(),
  procedureName: z.string(),
  procedureVersion: z.number().int().positive(),
  status: z.enum([
    'running',
    'waiting_input',
    'waiting_confirmation',
    'waiting_approval',
    'paused',
    'completed',
    'failed',
    'cancelled',
    'handed_off',
  ]),
  verificationStatus: z.enum(['not_started', 'pending', 'verified', 'failed', 'unknown']),
  actionReceiptStatus: z.enum(['verified', 'unknown', 'failed']).nullable(),
  traceCount: z.number().int().nonnegative(),
  createdAt: z.string(),
  finishedAt: z.string().nullable(),
  review: z
    .object({
      score: taskReviewScoreSchema,
      reason: taskReviewReasonSchema,
      reviewedAt: z.string(),
    })
    .nullable(),
});

export const taskQualityRunDetailSchema = z.object({
  runId: z.string(),
  status: z.enum([
    'running',
    'waiting_input',
    'waiting_confirmation',
    'waiting_approval',
    'paused',
    'completed',
    'failed',
    'cancelled',
    'handed_off',
  ]),
  verificationStatus: z.enum(['not_started', 'pending', 'verified', 'failed', 'unknown']),
  actions: z.array(
    z.object({
      runId: z.string(),
      actionName: z.string(),
      actionVersion: z.number().int().positive(),
      runStatus: z.string(),
      receiptStatus: z.enum(['verified', 'unknown', 'failed']).nullable(),
      evidenceSource: z.literal('readback').nullable(),
      verifiedAt: z.string().nullable(),
      createdAt: z.string(),
    }),
  ),
  traces: z.array(
    z.object({
      traceId: z.string(),
      model: z.string().nullable(),
      decision: z.enum(['answered', 'escalated', 'refused', 'error']),
      inputTokens: z.number().int().nonnegative(),
      outputTokens: z.number().int().nonnegative(),
      embeddingTokens: z.number().int().nonnegative(),
      costUsd: z.string(),
      latencyMs: z.number().int().nonnegative().nullable(),
      createdAt: z.string(),
    }),
  ),
});

export const taskReviewQueueSchema = z.object({
  data: z.array(taskReviewCandidateSchema),
  nextCursor: z.string().nullable(),
});

export const taskReviewDtoSchema = z.object({
  runId: z.string(),
  score: taskReviewScoreSchema,
  reason: taskReviewReasonSchema,
  reviewedBy: z.string(),
  reviewedAt: z.string(),
});

export type TaskQualityQuery = OutcomesQuery;
export type TaskReviewQuery = z.infer<typeof taskReviewQuerySchema>;
export type ProcedureQualityMetric = z.infer<typeof procedureQualityMetricSchema>;
export type ActionQualityMetric = z.infer<typeof actionQualityMetricSchema>;
export type TaskQualityReport = z.infer<typeof taskQualityReportSchema>;
export type TaskReviewInput = z.infer<typeof taskReviewInputSchema>;
export type TaskReviewCandidate = z.infer<typeof taskReviewCandidateSchema>;
export type TaskReviewQueue = z.infer<typeof taskReviewQueueSchema>;
export type TaskQualityRunDetail = z.infer<typeof taskQualityRunDetailSchema>;
export type TaskReviewDto = z.infer<typeof taskReviewDtoSchema>;
