// SPDX-License-Identifier: MIT
import { z } from 'zod';

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD.');

export const improvementIssueTypeSchema = z.enum([
  'unanswered_question',
  'procedure_failure',
  'repeated_handoff',
  'customer_complaint',
]);
export type ImprovementIssueType = z.infer<typeof improvementIssueTypeSchema>;

export const improvementSourceTypeSchema = z.enum(['message', 'procedure_run', 'conversation']);
export type ImprovementSourceType = z.infer<typeof improvementSourceTypeSchema>;

export const improvementSuggestionKindSchema = z.enum([
  'knowledge_edit',
  'procedure_edit',
  'regression_case',
]);
export type ImprovementSuggestionKind = z.infer<typeof improvementSuggestionKindSchema>;

export const improvementSuggestionStatusSchema = z.enum([
  'draft',
  'approved',
  'rejected',
  'linked',
]);

export const improvementGroupsQuerySchema = z
  .object({ from: day, to: day, botId: z.uuid().optional() })
  .refine(
    ({ from, to }) => {
      const fromMs = Date.parse(`${from}T00:00:00Z`);
      const toMs = Date.parse(`${to}T00:00:00Z`);
      return (
        Number.isFinite(fromMs) &&
        Number.isFinite(toMs) &&
        new Date(fromMs).toISOString().slice(0, 10) === from &&
        new Date(toMs).toISOString().slice(0, 10) === to &&
        from <= to
      );
    },
    { message: 'Use valid ordered calendar dates.', path: ['from'] },
  )
  .refine(
    ({ from, to }) =>
      (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000 + 1 <= 90,
    { message: 'The range may be at most 90 days.', path: ['to'] },
  );
export type ImprovementGroupsQuery = z.infer<typeof improvementGroupsQuerySchema>;

export const improvementIssueSchema = z.object({
  sourceType: improvementSourceTypeSchema,
  sourceId: z.uuid(),
  conversationId: z.uuid(),
  text: z.string().max(500),
  createdAt: z.iso.datetime(),
  procedureId: z.uuid().optional(),
  procedureName: z.string().optional(),
  procedureVersion: z.number().int().positive().optional(),
});
export type ImprovementIssue = z.infer<typeof improvementIssueSchema>;

export const improvementDailyCountSchema = z.object({
  day,
  count: z.number().int().nonnegative(),
});

export const improvementLinkedChangeSchema = z.object({
  suggestionId: z.uuid(),
  kind: improvementSuggestionKindSchema,
  title: z.string(),
  status: improvementSuggestionStatusSchema,
  linkedAt: z.iso.datetime().nullable(),
  resourceType: z.enum(['knowledge_source', 'procedure_version', 'eval_case']).nullable(),
  resourceId: z.uuid().nullable(),
  resourceVersion: z.number().int().positive().nullable(),
});

export const improvementGroupSchema = z.object({
  id: z.uuid(),
  botId: z.uuid(),
  botName: z.string(),
  issueType: improvementIssueTypeSchema,
  label: z.string(),
  customLabel: z.boolean(),
  occurrenceCount: z.number().int().nonnegative(),
  daily: z.array(improvementDailyCountSchema),
  examples: z.array(improvementIssueSchema),
  reviewedAt: z.iso.datetime().nullable(),
  reviewNote: z.string().nullable(),
  suggestions: z.array(improvementLinkedChangeSchema),
});
export type ImprovementGroup = z.infer<typeof improvementGroupSchema>;

export const improvementGroupsResponseSchema = z.object({
  groups: z.array(improvementGroupSchema),
  totalIssues: z.number().int().nonnegative(),
});
export type ImprovementGroupsResponse = z.infer<typeof improvementGroupsResponseSchema>;

export const improvementGroupLabelSchema = z.object({
  label: z.string().trim().min(2).max(160),
});
export type ImprovementGroupLabel = z.infer<typeof improvementGroupLabelSchema>;

export const improvementGroupMoveSchema = z
  .object({
    sourceType: improvementSourceTypeSchema,
    sourceId: z.uuid(),
    targetGroupId: z.uuid().optional(),
    newGroupLabel: z.string().trim().min(2).max(160).optional(),
  })
  .refine(
    ({ targetGroupId, newGroupLabel }) =>
      Number(targetGroupId !== undefined) + Number(newGroupLabel !== undefined) === 1,
    { message: 'Choose an existing group or name a new group.' },
  );
export type ImprovementGroupMove = z.infer<typeof improvementGroupMoveSchema>;

export const improvementGroupReviewSchema = z.object({
  note: z.string().trim().max(1000).default(''),
});
export type ImprovementGroupReview = z.infer<typeof improvementGroupReviewSchema>;

export const createImprovementSuggestionSchema = z.object({
  kind: improvementSuggestionKindSchema,
  title: z.string().trim().min(3).max(160).optional(),
  detail: z.string().trim().max(4000).optional(),
});
export type CreateImprovementSuggestionRequest = z.infer<typeof createImprovementSuggestionSchema>;

export const improvementSuggestionDecisionSchema = z.object({
  decision: z.enum(['approve', 'reject']),
  reason: z.string().trim().max(500).optional(),
});
export type ImprovementSuggestionDecision = z.infer<typeof improvementSuggestionDecisionSchema>;

export const improvementSuggestionLinkSchema = z
  .object({
    resourceType: z.enum(['knowledge_source', 'procedure_version', 'eval_case']),
    resourceId: z.uuid(),
    resourceVersion: z.number().int().positive().optional(),
  })
  .refine(
    ({ resourceType, resourceVersion }) =>
      (resourceType === 'procedure_version') === (resourceVersion !== undefined),
    { message: 'Procedure links require a published version number.' },
  );
export type ImprovementSuggestionLink = z.infer<typeof improvementSuggestionLinkSchema>;

export const improvementSuggestionSchema = z.object({
  id: z.uuid(),
  groupId: z.uuid(),
  botId: z.uuid(),
  kind: improvementSuggestionKindSchema,
  title: z.string(),
  detail: z.string(),
  status: improvementSuggestionStatusSchema,
  createdAt: z.iso.datetime(),
  reviewedAt: z.iso.datetime().nullable(),
  rejectReason: z.string().nullable(),
  linkedAt: z.iso.datetime().nullable(),
  linkedResourceType: z.enum(['knowledge_source', 'procedure_version', 'eval_case']).nullable(),
  linkedResourceId: z.uuid().nullable(),
  linkedResourceVersion: z.number().int().positive().nullable(),
});
export type ImprovementSuggestion = z.infer<typeof improvementSuggestionSchema>;
