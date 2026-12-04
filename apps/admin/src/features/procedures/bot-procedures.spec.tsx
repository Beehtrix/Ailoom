// SPDX-License-Identifier: AGPL-3.0-only
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';

import { WorkspaceRoleProvider } from '@/components/role-gate';
import { strings } from '@/strings';
import { mockApi } from '@/test/fetch';
import { renderWithQuery } from '@/test/render';
import type { Role } from '@app/shared';

import { BotProcedures } from './components/bot-procedures';

const WS = '0193b502-331d-7b12-8af4-6322e278e3f1';
const BOT = '0193b502-331d-7b12-8af4-6322e278e3f2';
const PROCEDURE = '0193b502-331d-7b12-8af4-6322e278e3f3';
const ADMIN: Role = 'admin';

const dto = {
  id: PROCEDURE,
  botId: BOT,
  name: 'resend_invoice',
  draftVersion: 1,
  publishedVersion: null,
  enabled: false,
  updatedAt: '2026-12-04T10:00:00.000Z',
};

describe('BotProcedures', () => {
  it('validates the definition and saves a new draft with schema defaults', async () => {
    let created = false;
    const calls = mockApi({
      [`GET /api/v1/workspaces/${WS}/bots/${BOT}/procedures`]: () => [200, created ? [dto] : []],
      [`GET /api/v1/workspaces/${WS}/bots/${BOT}/procedures/control`]: [
        200,
        { enabled: false, updatedAt: null },
      ],
      [`POST /api/v1/workspaces/${WS}/bots/${BOT}/procedures`]: () => {
        created = true;
        return [201, dto];
      },
      [`GET /api/v1/workspaces/${WS}/bots/${BOT}/procedures/${PROCEDURE}`]: [
        200,
        {
          ...dto,
          draft: {
            version: 1,
            config: {
              ...strings.procedures.configSample,
              deadlineMinutes: 1440,
            },
          },
          versions: [],
        },
      ],
    });
    renderWithQuery(
      <WorkspaceRoleProvider role={ADMIN}>
        <BotProcedures workspaceId={WS} botId={BOT} />
      </WorkspaceRoleProvider>,
    );

    await userEvent.click(await screen.findByRole('button', { name: strings.procedures.save }));

    expect(await screen.findByText('resend_invoice')).toBeInTheDocument();
    const createCall = calls.find((call) => call.method === 'POST');
    expect(createCall?.body).toMatchObject({
      name: 'resend_invoice',
      deadlineMinutes: 1440,
      steps: [{ type: 'finish' }],
    });
  });

  it('disables save for malformed JSON', async () => {
    mockApi({
      [`GET /api/v1/workspaces/${WS}/bots/${BOT}/procedures`]: [200, []],
      [`GET /api/v1/workspaces/${WS}/bots/${BOT}/procedures/control`]: [
        200,
        { enabled: false, updatedAt: null },
      ],
    });
    renderWithQuery(
      <WorkspaceRoleProvider role={ADMIN}>
        <BotProcedures workspaceId={WS} botId={BOT} />
      </WorkspaceRoleProvider>,
    );

    const editor = await screen.findByRole('textbox', { name: strings.procedures.definition });
    await userEvent.clear(editor);
    await userEvent.type(editor, 'malformed json');

    expect(screen.getByRole('button', { name: strings.procedures.save })).toBeDisabled();
  });

  it('runs draft simulations and displays the baseline comparison before publication', async () => {
    const report = {
      version: 1,
      passed: true,
      cases: [
        {
          name: 'invoice request completes',
          passed: true,
          failures: [],
          actual: {
            selected: true,
            status: 'completed',
            actionIds: [],
            verificationStatus: 'not_started',
            finalMessage: 'I have received your invoice request.',
          },
          baseline: {
            selected: false,
            status: null,
            actionIds: [],
            verificationStatus: 'not_started',
            finalMessage: '',
          },
        },
      ],
    };
    const calls = mockApi({
      [`GET /api/v1/workspaces/${WS}/bots/${BOT}/procedures`]: [200, [dto]],
      [`GET /api/v1/workspaces/${WS}/bots/${BOT}/procedures/control`]: [
        200,
        { enabled: false, updatedAt: null },
      ],
      [`GET /api/v1/workspaces/${WS}/bots/${BOT}/procedures/${PROCEDURE}`]: [
        200,
        {
          ...dto,
          draft: { version: 1, config: strings.procedures.configSample },
          versions: [],
        },
      ],
      [`POST /api/v1/workspaces/${WS}/bots/${BOT}/procedures/${PROCEDURE}/simulate`]: [200, report],
    });
    renderWithQuery(
      <WorkspaceRoleProvider role={ADMIN}>
        <BotProcedures workspaceId={WS} botId={BOT} />
      </WorkspaceRoleProvider>,
    );

    await userEvent.click(await screen.findByRole('button', { name: /resend_invoice/ }));

    await userEvent.click(
      await screen.findByRole('button', { name: strings.procedures.runSimulations }),
    );

    expect(await screen.findByText(strings.procedures.simulationPassed)).toBeInTheDocument();
    expect(calls.some((call) => call.method === 'POST')).toBe(true);
    expect(screen.getByText(/invoice request completes/)).toBeInTheDocument();
  });
});
