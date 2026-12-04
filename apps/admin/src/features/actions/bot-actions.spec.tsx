// SPDX-License-Identifier: AGPL-3.0-only
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';

import { WorkspaceRoleProvider } from '@/components/role-gate';
import { strings } from '@/strings';
import { mockApi } from '@/test/fetch';
import { renderWithQuery } from '@/test/render';
import type { Role } from '@app/shared';

import { BotActions } from './components/bot-actions';

const ADMIN: Role = 'admin';
const WS = '0193b502-331d-7b12-8af4-6322e278e3f1';
const BOT = '0193b502-331d-7b12-8af4-6322e278e3f2';

describe('BotActions', () => {
  it('loads the SaaS account-change starter with a synthetic sandbox test input', async () => {
    mockApi({
      ['GET /api/v1/workspaces/' + WS + '/bots/' + BOT + '/actions']: [200, []],
      ['GET /api/v1/workspaces/' + WS + '/actions/control']: [
        200,
        { enabled: false, updatedAt: null },
      ],
    });
    renderWithQuery(
      <WorkspaceRoleProvider role={ADMIN}>
        <BotActions workspaceId={WS} botId={BOT} />
      </WorkspaceRoleProvider>,
    );

    await screen.findByLabelText(strings.actions.config);
    await userEvent.selectOptions(
      screen.getByLabelText(strings.actions.starterTemplate),
      'saas_account_change',
    );

    expect(screen.getByLabelText<HTMLTextAreaElement>(strings.actions.config).value).toContain(
      'update_account_profile',
    );
    expect(screen.getByLabelText<HTMLTextAreaElement>(strings.actions.testData).value).toContain(
      'sandbox-account-123',
    );
  });

  it('lets an admin operate the workspace kill switch', async () => {
    const calls = mockApi({
      ['GET /api/v1/workspaces/' + WS + '/bots/' + BOT + '/actions']: [200, []],
      ['GET /api/v1/workspaces/' + WS + '/actions/control']: [
        200,
        { enabled: false, updatedAt: null },
      ],
      ['PATCH /api/v1/workspaces/' + WS + '/actions/control']: [
        200,
        { enabled: true, updatedAt: '2026-12-03T00:00:00.000Z' },
      ],
    });
    renderWithQuery(
      <WorkspaceRoleProvider role={ADMIN}>
        <BotActions workspaceId={WS} botId={BOT} />
      </WorkspaceRoleProvider>,
    );

    await userEvent.click(await screen.findByLabelText(strings.actions.workspaceSwitch));

    expect(calls.find((call) => call.method === 'PATCH')?.body).toEqual({ enabled: true });
    expect(screen.getByRole('button', { name: strings.actions.new })).toBeInTheDocument();
  });
});
