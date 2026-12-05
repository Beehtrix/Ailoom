// SPDX-License-Identifier: AGPL-3.0-only
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';

import { strings } from '@/strings';
import { mockApi } from '@/test/fetch';
import { renderWithQuery } from '@/test/render';

import { ProcedureRunsPanel } from './components/procedure-runs-panel';

const WS = '0193b502-331d-7b12-8af4-6322e278e3f1';
const CONVERSATION = '0193b502-331d-7b12-8af4-6322e278e3f2';
const RUN = '0193b502-331d-7b12-8af4-6322e278e3f3';
const ACTION_RUN = '0193b502-331d-7b12-8af4-6322e278e3f4';

const run = {
  id: RUN,
  botId: '0193b502-331d-7b12-8af4-6322e278e3f5',
  procedureId: '0193b502-331d-7b12-8af4-6322e278e3f6',
  procedureName: 'update_delivery_address',
  procedureVersion: 3,
  conversationId: CONVERSATION,
  currentStep: 4,
  stepType: 'act',
  variables: { address: '[hidden]' },
  status: 'waiting_approval',
  verificationStatus: 'pending',
  pendingActionRunId: ACTION_RUN,
  deadline: '2026-12-05T10:00:00.000Z',
  nextDueAt: null,
  retryCount: 0,
  retryBudget: 3,
  followUpEnabled: false,
  outcome: null,
  version: 7,
  updatedAt: '2026-12-04T10:00:00.000Z',
} as const;

describe('ProcedureRunsPanel', () => {
  it('shows masked run state and sends the agent approval decision', async () => {
    const calls = mockApi({
      [`GET /api/v1/workspaces/${WS}/procedure-runs`]: [200, [run]],
      [`PATCH /api/v1/workspaces/${WS}/procedure-runs/${RUN}/approval`]: [
        200,
        { ...run, status: 'running', version: 8 },
      ],
    });
    renderWithQuery(<ProcedureRunsPanel workspaceId={WS} conversationId={CONVERSATION} enabled />);

    expect(await screen.findByText('update_delivery_address · v3')).toBeInTheDocument();
    expect(
      screen.getByText(
        (_, element) => element?.tagName === 'SPAN' && element.textContent === 'address: [hidden]',
      ),
    ).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: strings.procedures.approveRun }));

    expect(calls.find((call) => call.method === 'PATCH')?.body).toEqual({ approved: true });
  });

  it('lets agents resume or finish an external wait from the inbox', async () => {
    const waiting = { ...run, status: 'waiting_external', nextDueAt: '2026-12-05T11:00:00.000Z' };
    const calls = mockApi({
      [`GET /api/v1/workspaces/${WS}/procedure-runs`]: [200, [waiting]],
      [`POST /api/v1/workspaces/${WS}/procedure-runs/${RUN}/complete`]: [
        200,
        {
          ...waiting,
          status: 'completed',
          outcome: 'agent_completed',
          nextDueAt: null,
          version: 8,
        },
      ],
    });
    renderWithQuery(<ProcedureRunsPanel workspaceId={WS} conversationId={CONVERSATION} enabled />);

    expect(await screen.findByText(strings.procedures.nextDueLabel)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: strings.procedures.resumeRun })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: strings.procedures.completeRun }));

    expect(calls.find((call) => call.url.endsWith(`/${RUN}/complete`))?.method).toBe('POST');
  });
});
