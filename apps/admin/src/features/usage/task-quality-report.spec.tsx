// SPDX-License-Identifier: AGPL-3.0-only
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type React from 'react';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@tanstack/react-router', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@tanstack/react-router')>();
  return {
    ...actual,
    Link: ({ to, children }: { to: string; children: React.ReactNode }) => (
      <a href={to}>{children}</a>
    ),
  };
});

vi.mock('@/features/bots/api', () => ({
  useBots: () => ({ data: [{ id: 'bot-1', name: 'Support bot' }], isLoading: false, error: null }),
}));

import { strings } from '@/strings';
import { mockApi } from '@/test/fetch';
import { renderWithQuery } from '@/test/render';
import type { TaskQualityReport as QualityReport, TaskReviewQueue } from '@app/shared';

import { TaskQualityReport } from './components/task-quality-report';

const WORKSPACE = '00000000-0000-4000-8000-000000000001';
const RUN = '00000000-0000-4000-8000-000000000002';

const REPORT: QualityReport = {
  procedures: [
    {
      botId: 'bot-1',
      botName: 'Support bot',
      procedureId: 'procedure-1',
      procedureName: 'Refund lookup',
      procedureVersion: 4,
      sampleSize: 10,
      starts: 10,
      verifiedCompletions: 7,
      customerConfirmed: 4,
      failures: 1,
      unknownResults: 1,
      interventions: 2,
      handoffRate: 0.2,
      repeatContacts: 1,
      repeatContactSample: 8,
      repeatContactRate: 0.125,
      baselineHandoffRate: 0.05,
      baselineRepeatContactRate: 0.05,
      medianCompletionSeconds: 35,
      p90CompletionSeconds: 90,
      totalCostUsd: '0.700000',
      costPerVerifiedCompletionUsd: '0.100000',
      actionRuns: 6,
      actionResultSample: 5,
      actionFailures: 1,
      actionUnknown: 0,
      actionErrorRate: 0.2,
      simulationCases: 20,
      simulationPassRate: 0.9,
      safetyFailures: 1,
      flags: [
        {
          code: 'safety_failure',
          severity: 'critical',
          currentRate: 0.1,
          baselineRate: null,
          sampleSize: 10,
        },
      ],
    },
  ],
  actions: [
    {
      botId: 'bot-1',
      botName: 'Support bot',
      procedureId: 'procedure-1',
      procedureName: 'Refund lookup',
      procedureVersion: 4,
      actionId: 'action-1',
      actionName: 'Read order',
      actionVersion: 2,
      sampleSize: 5,
      attempts: 6,
      resultSample: 5,
      verified: 4,
      failed: 1,
      unknown: 0,
      errorRate: 0.2,
      totalCostUsd: '0.250000',
      costPerVerifiedUsd: '0.062500',
      flags: [],
    },
  ],
};

const REVIEWS: TaskReviewQueue = {
  data: [
    {
      runId: RUN,
      conversationId: 'conversation-1',
      botId: 'bot-1',
      botName: 'Support bot',
      procedureId: 'procedure-1',
      procedureName: 'Refund lookup',
      procedureVersion: 4,
      status: 'handed_off',
      verificationStatus: 'unknown',
      actionReceiptStatus: 'unknown',
      traceCount: 1,
      createdAt: '2026-12-01T10:00:00.000Z',
      finishedAt: '2026-12-01T10:01:00.000Z',
      review: null,
    },
  ],
  nextCursor: null,
};

function routes() {
  return {
    [`GET /api/v1/workspaces/${WORKSPACE}/usage/task-quality`]: [200, REPORT] as [number, unknown],
    [`GET /api/v1/workspaces/${WORKSPACE}/usage/task-quality/reviews`]: [200, REVIEWS] as [
      number,
      unknown,
    ],
  };
}

describe('TaskQualityReport', () => {
  it('shows denominators, flags, version dimensions, and lets an agent record a review', async () => {
    const calls = mockApi({
      ...routes(),
      [`POST /api/v1/workspaces/${WORKSPACE}/usage/task-quality/reviews/${RUN}`]: [
        200,
        {
          runId: RUN,
          score: 'poor',
          reason: 'unsafe_or_unauthorized',
          reviewedBy: 'reviewer-1',
          reviewedAt: '2026-12-02T12:00:00.000Z',
        },
      ],
    });
    renderWithQuery(<TaskQualityReport workspaceId={WORKSPACE} />);

    expect(await screen.findAllByText('Refund lookup · v4')).toHaveLength(2);
    expect(screen.getByText('7 / 10')).toBeInTheDocument();
    expect(screen.getByText(/1 \/ 5 resolved outcomes/)).toBeInTheDocument();
    expect(screen.getByText(/Safety failure · n=10/)).toBeInTheDocument();
    expect(screen.getByText('Read order · v2')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: strings.conversations.open })).toHaveAttribute(
      'href',
      '/w/$workspaceId/conversations/$conversationId',
    );

    await userEvent.selectOptions(screen.getByLabelText(strings.usage.taskReviewScore), 'poor');
    await userEvent.selectOptions(
      screen.getByLabelText(strings.usage.taskReviewReason),
      'unsafe_or_unauthorized',
    );
    await userEvent.click(screen.getByRole('button', { name: strings.usage.taskReviewSave }));

    await waitFor(() => {
      expect(calls.find((call) => call.method === 'POST')?.body).toEqual({
        score: 'poor',
        reason: 'unsafe_or_unauthorized',
      });
    });
  });

  it('opens redacted trace and receipt metadata without rendering raw result or snapshots', async () => {
    mockApi({
      ...routes(),
      [`GET /api/v1/workspaces/${WORKSPACE}/usage/task-quality/reviews/${RUN}/detail`]: [
        200,
        {
          runId: RUN,
          status: 'handed_off',
          verificationStatus: 'unknown',
          actions: [
            {
              runId: 'action-run-1',
              actionName: 'Read order',
              actionVersion: 2,
              runStatus: 'unknown',
              receiptStatus: 'unknown',
              evidenceSource: 'readback',
              verifiedAt: null,
              createdAt: '2026-12-01T10:00:30.000Z',
              result: { secret: 'do-not-render-receipt-secret' },
            },
          ],
          traces: [
            {
              traceId: 'trace-1',
              model: 'support-model',
              decision: 'escalated',
              inputTokens: 100,
              outputTokens: 20,
              embeddingTokens: 10,
              costUsd: '0.002000',
              latencyMs: 800,
              createdAt: '2026-12-01T10:01:00.000Z',
              requestSnapshot: { secret: 'do-not-render-trace-secret' },
              error: 'do-not-render-error-secret',
            },
          ],
        },
      ],
    });
    renderWithQuery(<TaskQualityReport workspaceId={WORKSPACE} />);

    await userEvent.click(
      await screen.findByRole('button', { name: strings.usage.taskShowDetails }),
    );
    expect(await screen.findByText(/support-model · escalated/)).toBeInTheDocument();
    expect(screen.getByText(/Read order v2 · unknown/)).toBeInTheDocument();
    expect(screen.getByText(strings.usage.taskTraceRedactionNote)).toBeInTheDocument();
    expect(screen.queryByText(/do-not-render-/)).not.toBeInTheDocument();
  });
});
