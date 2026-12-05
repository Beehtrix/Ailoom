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
