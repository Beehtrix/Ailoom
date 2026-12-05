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
  useBots: () => ({ data: [{ id: '00000000-0000-4000-8000-000000000002', name: 'Support bot' }] }),
}));

import { WorkspaceRoleProvider } from '@/components/role-gate';
import { strings } from '@/strings';
import { mockApi } from '@/test/fetch';
import { renderWithQuery } from '@/test/render';

import { ImprovementsReport } from './components/improvements-report';

const WORKSPACE = '00000000-0000-4000-8000-000000000001';
const BOT = '00000000-0000-4000-8000-000000000002';
const GROUP = '00000000-0000-4000-8000-000000000003';
const SUGGESTION = '00000000-0000-4000-8000-000000000004';
const MESSAGE = '00000000-0000-4000-8000-000000000005';
const CONVERSATION = '00000000-0000-4000-8000-000000000006';
const DATASET = '00000000-0000-4000-8000-000000000007';
const CASE = '00000000-0000-4000-8000-000000000008';
const ADMIN_ROLE_PROPS = { role: 'admin' as const };

function issueReport() {
  return {
    totalIssues: 1,
    groups: [
      {
        id: GROUP,
        botId: BOT,
        botName: 'Support bot',
        issueType: 'customer_complaint' as const,
        label: 'Related customer complaints',
        customLabel: false,
        occurrenceCount: 1,
        daily: [{ day: '2026-12-02', count: 1 }],
        examples: [
          {
            sourceType: 'message' as const,
            sourceId: MESSAGE,
            conversationId: CONVERSATION,
            text: 'Where is my order?',
            createdAt: '2026-12-02T10:00:00.000Z',
          },
        ],
        reviewedAt: '2026-12-03T10:00:00.000Z',
        reviewNote: null,
        suggestions: [
          {
            suggestionId: SUGGESTION,
            kind: 'regression_case' as const,
            title: 'Add a regression case for the reviewed support failure',
            status: 'approved' as const,
            linkedAt: null,
            resourceType: null,
            resourceId: null,
            resourceVersion: null,
          },
        ],
      },
    ],
  };
}

describe('ImprovementsReport', () => {
  it('turns an approved customer complaint into an editable regression case and links it', async () => {
    const calls = mockApi({
      [`GET /api/v1/workspaces/${WORKSPACE}/usage/improvements/groups`]: [200, issueReport()],
      [`GET /api/v1/workspaces/${WORKSPACE}/bots/${BOT}/eval/datasets`]: [
        200,
        [
          {
            id: DATASET,
            botId: BOT,
            name: 'Support regression suite',
            description: null,
            allowPartial: false,
            createdAt: '2026-12-01T00:00:00.000Z',
            updatedAt: '2026-12-01T00:00:00.000Z',
          },
        ],
      ],
      [`POST /api/v1/workspaces/${WORKSPACE}/bots/${BOT}/eval/datasets/${DATASET}/cases`]: [
        200,
        {
          data: [
            {
              id: CASE,
              datasetId: DATASET,
              question: 'Where is order 42?',
              history: [],
              expectedAnswer: 'The order is in transit.',
              expectedDocumentIds: [],
              mustInclude: [],
              mustNotInclude: [],
              toolFixtures: [],
              expectHandoff: null,
              needsExpectation: false,
              origin: 'feedback',
              originRef: MESSAGE,
              createdAt: '2026-12-04T00:00:00.000Z',
              updatedAt: '2026-12-04T00:00:00.000Z',
            },
          ],
        },
      ],
      [`POST /api/v1/workspaces/${WORKSPACE}/usage/improvements/suggestions/${SUGGESTION}/link`]: [
        200,
        {
          id: SUGGESTION,
          groupId: GROUP,
          botId: BOT,
          kind: 'regression_case',
          title: 'Add a regression case for the reviewed support failure',
          detail: 'Draft only',
          status: 'linked',
          createdAt: '2026-12-03T10:00:00.000Z',
          reviewedAt: '2026-12-03T10:00:00.000Z',
          rejectReason: null,
          linkedAt: '2026-12-04T00:00:00.000Z',
          linkedResourceType: 'eval_case',
          linkedResourceId: CASE,
          linkedResourceVersion: null,
        },
      ],
    });
    renderWithQuery(
      <WorkspaceRoleProvider {...ADMIN_ROLE_PROPS}>
        <ImprovementsReport workspaceId={WORKSPACE} />
      </WorkspaceRoleProvider>,
    );

    expect(await screen.findAllByText('Where is my order?')).toHaveLength(2);
    expect(screen.getByText(strings.usage.improvementsPrivacy)).toBeInTheDocument();
    await userEvent.selectOptions(
      await screen.findByLabelText(strings.usage.improvementsDataset),
      DATASET,
    );
    await userEvent.clear(screen.getByLabelText(strings.usage.question));
    await userEvent.type(screen.getByLabelText(strings.usage.question), 'Where is order 42?');
    await userEvent.type(
      screen.getByLabelText(strings.usage.improvementsExpectedAnswer),
      'The order is in transit.',
    );
    await userEvent.click(
      screen.getByRole('button', { name: strings.usage.improvementsAddRegression }),
    );
    await userEvent.click(
      await screen.findByRole('button', { name: strings.usage.improvementsLinkCase }),
    );

    await waitFor(() => {
      const createCall = calls.find(
        (call) => call.method === 'POST' && call.url.includes('/eval/datasets/'),
      );
      expect(createCall?.body).toMatchObject({
        question: 'Where is order 42?',
        expectedAnswer: 'The order is in transit.',
        origin: 'feedback',
        originRef: MESSAGE,
        needsExpectation: false,
      });
      const linkCall = calls.find(
        (call) => call.method === 'POST' && call.url.includes('/improvements/suggestions/'),
      );
      expect(linkCall?.body).toEqual({ resourceType: 'eval_case', resourceId: CASE });
    });
  });
});
