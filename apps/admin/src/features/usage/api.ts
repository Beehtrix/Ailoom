// SPDX-License-Identifier: AGPL-3.0-only
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { z } from 'zod';

import { api } from '@/lib/api-client';
import {
  feedbackItemSchema,
  knowledgeGapsReportSchema,
  taskQualityReportSchema,
  taskQualityRunDetailSchema,
  taskReviewDtoSchema,
  taskReviewInputSchema,
  taskReviewQueueSchema,
  improvementGroupsResponseSchema,
  improvementSuggestionSchema,
  improvementGroupLabelSchema,
  improvementGroupMoveSchema,
  improvementGroupReviewSchema,
  createImprovementSuggestionSchema,
  improvementSuggestionDecisionSchema,
  improvementSuggestionLinkSchema,
  type UsageReport,
  outcomesDtoSchema,
  usageReportSchema,
  unansweredItemSchema,
} from '@app/shared';

export interface UsageRange {
  from: string;
  to: string;
  botId?: string;
}

function query(params: Record<string, string | number | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== '') search.set(key, String(value));
  }
  const text = search.toString();
  return text === '' ? '' : `?${text}`;
}

export function usageExportUrl(workspaceId: string, range: UsageRange): string {
  return `/api/v1/workspaces/${workspaceId}/usage/export${query({
    from: range.from,
    to: range.to,
    botId: range.botId,
  })}`;
}

export function useCursorPager() {
  const [cursor, setCursor] = useState<string | undefined>(undefined);
  const [stack, setStack] = useState<(string | undefined)[]>([]);

  return {
    cursor,
    hasPrevious: stack.length > 0,
    next(nextCursor: string): void {
      setStack((current) => [...current, cursor]);
      setCursor(nextCursor);
    },
    previous(): void {
      setStack((current) => current.slice(0, -1));
      setCursor(stack.at(-1));
    },
    reset(): void {
      setStack([]);
      setCursor(undefined);
    },
  };
}

export function defaultUsageRange(now = new Date()): { from: string; to: string } {
  const to = now.toISOString().slice(0, 10);
  const from = `${to.slice(0, 7)}-01`;
  return { from, to };
}

export function useUsage(workspaceId: string, range: UsageRange) {
  return useQuery({
    queryKey: ['workspaces', workspaceId, 'usage', range],
    queryFn: () =>
      api(`/v1/workspaces/${workspaceId}/usage${query({ ...range })}`, {
        schema: usageReportSchema,
      }),
  });
}

export function useOutcomes(workspaceId: string, range: UsageRange) {
  return useQuery({
    queryKey: ['workspaces', workspaceId, 'usage', 'outcomes', range],
    queryFn: () =>
      api(`/v1/workspaces/${workspaceId}/usage/outcomes${query({ ...range })}`, {
        schema: outcomesDtoSchema,
      }),
  });
}

export function useTaskQuality(workspaceId: string, range: UsageRange) {
  return useQuery({
    queryKey: ['workspaces', workspaceId, 'usage', 'task-quality', range],
    queryFn: () =>
      api(`/v1/workspaces/${workspaceId}/usage/task-quality${query({ ...range })}`, {
        schema: taskQualityReportSchema,
      }),
  });
}

export function useTaskReviewQueue(workspaceId: string, range: UsageRange & { cursor?: string }) {
  return useQuery({
    queryKey: ['workspaces', workspaceId, 'usage', 'task-quality', 'reviews', range],
    queryFn: () =>
      api(`/v1/workspaces/${workspaceId}/usage/task-quality/reviews${query({ ...range })}`, {
        schema: taskReviewQueueSchema,
      }),
  });
}

export function useTaskQualityRunDetail(workspaceId: string, runId: string, enabled: boolean) {
  return useQuery({
    queryKey: ['workspaces', workspaceId, 'usage', 'task-quality', 'run', runId],
    queryFn: () =>
      api(`/v1/workspaces/${workspaceId}/usage/task-quality/reviews/${runId}/detail`, {
        schema: taskQualityRunDetailSchema,
      }),
    enabled,
  });
}

const improvementsKey = (workspaceId: string) =>
  ['workspaces', workspaceId, 'usage', 'improvements'] as const;

export function useImprovementGroups(workspaceId: string, range: UsageRange) {
  return useQuery({
    queryKey: [...improvementsKey(workspaceId), 'groups', range],
    queryFn: () =>
      api(`/v1/workspaces/${workspaceId}/usage/improvements/groups${query({ ...range })}`, {
        schema: improvementGroupsResponseSchema,
      }),
  });
}

export function useRenameImprovementGroup(workspaceId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ groupId, label }: { groupId: string; label: string }) =>
      api(`/v1/workspaces/${workspaceId}/usage/improvements/groups/${groupId}`, {
        method: 'PATCH',
        body: improvementGroupLabelSchema.parse({ label }),
        schema: z.object({ id: z.string(), label: z.string() }),
      }),
    onSuccess: () => client.invalidateQueries({ queryKey: improvementsKey(workspaceId) }),
  });
}

export function useMoveImprovementIssue(workspaceId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: {
      groupId: string;
      sourceType: 'message' | 'procedure_run' | 'conversation';
      sourceId: string;
      targetGroupId?: string;
      newGroupLabel?: string;
    }) => {
      const { groupId, ...body } = input;
      return api(`/v1/workspaces/${workspaceId}/usage/improvements/groups/${groupId}/members`, {
        method: 'POST',
        body: improvementGroupMoveSchema.parse(body),
        schema: z.object({ groupId: z.string() }),
      });
    },
    onSuccess: () => client.invalidateQueries({ queryKey: improvementsKey(workspaceId) }),
  });
}

export function useReviewImprovementGroup(workspaceId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ groupId, note }: { groupId: string; note: string }) =>
      api(`/v1/workspaces/${workspaceId}/usage/improvements/groups/${groupId}/review`, {
        method: 'POST',
        body: improvementGroupReviewSchema.parse({ note }),
        schema: z.object({ reviewedAt: z.string() }),
      }),
    onSuccess: () => client.invalidateQueries({ queryKey: improvementsKey(workspaceId) }),
  });
}

export function useCreateImprovementSuggestion(workspaceId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: {
      groupId: string;
      kind: 'knowledge_edit' | 'procedure_edit' | 'regression_case';
      title?: string;
      detail?: string;
    }) => {
      const { groupId, ...body } = input;
      return api(`/v1/workspaces/${workspaceId}/usage/improvements/groups/${groupId}/suggestions`, {
        method: 'POST',
        body: createImprovementSuggestionSchema.parse(body),
        schema: improvementSuggestionSchema,
      });
    },
    onSuccess: () => client.invalidateQueries({ queryKey: improvementsKey(workspaceId) }),
  });
}

export function useDecideImprovementSuggestion(workspaceId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: {
      suggestionId: string;
      decision: 'approve' | 'reject';
      reason?: string;
    }) => {
      const { suggestionId, ...body } = input;
      return api(
        `/v1/workspaces/${workspaceId}/usage/improvements/suggestions/${suggestionId}/review`,
        {
          method: 'POST',
          body: improvementSuggestionDecisionSchema.parse(body),
          schema: improvementSuggestionSchema,
        },
      );
    },
    onSuccess: () => client.invalidateQueries({ queryKey: improvementsKey(workspaceId) }),
  });
}

export function useLinkImprovementSuggestion(workspaceId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: {
      suggestionId: string;
      resourceType: 'knowledge_source' | 'procedure_version' | 'eval_case';
      resourceId: string;
      resourceVersion?: number;
    }) => {
      const { suggestionId, ...body } = input;
      return api(
        `/v1/workspaces/${workspaceId}/usage/improvements/suggestions/${suggestionId}/link`,
        {
          method: 'POST',
          body: improvementSuggestionLinkSchema.parse(body),
          schema: improvementSuggestionSchema,
        },
      );
    },
    onSuccess: () => client.invalidateQueries({ queryKey: improvementsKey(workspaceId) }),
  });
}

export function useSaveTaskReview(workspaceId: string, range: UsageRange) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ runId, score, reason }: { runId: string; score: string; reason: string }) =>
      api(`/v1/workspaces/${workspaceId}/usage/task-quality/reviews/${runId}`, {
        method: 'POST',
        body: taskReviewInputSchema.parse({ score, reason }),
        schema: taskReviewDtoSchema,
      }),
    onSuccess: () =>
      client.invalidateQueries({
        queryKey: ['workspaces', workspaceId, 'usage', 'task-quality', 'reviews', range],
      }),
  });
}

export function useUnanswered(
  workspaceId: string,
  filters: { botId?: string; cursor?: string; limit?: number },
) {
  return useQuery({
    queryKey: ['workspaces', workspaceId, 'unanswered', filters],
    queryFn: () =>
      api(`/v1/workspaces/${workspaceId}/unanswered${query({ ...filters })}`, {
        schema: z.object({
          data: z.array(unansweredItemSchema),
          nextCursor: z.string().nullable(),
        }),
      }),
  });
}

export function useKnowledgeGaps(workspaceId: string, range: UsageRange) {
  return useQuery({
    queryKey: ['workspaces', workspaceId, 'knowledge-gaps', range],
    queryFn: () =>
      api(`/v1/workspaces/${workspaceId}/knowledge-gaps${query({ ...range })}`, {
        schema: knowledgeGapsReportSchema,
      }),
  });
}

export function useFeedback(
  workspaceId: string,
  filters: { botId?: string; rating?: '-1' | '1'; cursor?: string; limit?: number },
) {
  return useQuery({
    queryKey: ['workspaces', workspaceId, 'feedback', filters],
    queryFn: () =>
      api(`/v1/workspaces/${workspaceId}/feedback${query({ ...filters })}`, {
        schema: z.object({
          data: z.array(feedbackItemSchema),
          nextCursor: z.string().nullable(),
        }),
      }),
  });
}

export function positiveRate(report: UsageReport): string | null {
  const rate = report.feedback.positiveRate;
  return rate === null ? null : `${(rate * 100).toFixed(1)}%`;
}

export function escalationRate(report: UsageReport): string {
  if (report.totals.visitorMessages === 0) return '—';
  return `${((report.totals.escalations / report.totals.visitorMessages) * 100).toFixed(1)}%`;
}
