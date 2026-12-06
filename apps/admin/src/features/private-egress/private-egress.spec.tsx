// SPDX-License-Identifier: AGPL-3.0-only
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';

import { WorkspaceRoleProvider } from '@/components/role-gate';
import { mockApi } from '@/test/fetch';
import { renderWithQuery } from '@/test/render';

import { PrivateEgressSettings } from './private-egress-settings';

const WORKSPACE = '0190b000-0000-7000-8000-000000000003';
const AGENT = '0190b000-0000-7000-8000-000000000007';

function renderSettings() {
  return renderWithQuery(
    // eslint-disable-next-line jsx-a11y/aria-role -- this is the workspace role context, not an ARIA role
    <WorkspaceRoleProvider role="admin">
      <PrivateEgressSettings workspaceId={WORKSPACE} />
    </WorkspaceRoleProvider>,
  );
}

describe('PrivateEgressSettings', () => {
  it('creates agents and reveals their bearer token once', async () => {
    const calls = mockApi({
      [`GET /api/v1/workspaces/${WORKSPACE}/private-egress/agents`]: [200, []],
      [`GET /api/v1/workspaces/${WORKSPACE}/private-egress/connections`]: [200, []],
      [`POST /api/v1/workspaces/${WORKSPACE}/private-egress/agents`]: [
        201,
        {
          id: AGENT,
          name: 'Private API agent',
          token: `egress_${AGENT}_one_time_secret_abcdefghijklmnop`,
          tokenSuffix: 'abcdefgh',
        },
      ],
    });
    renderSettings();

    await userEvent.click(await screen.findByRole('button', { name: 'Register agent' }));
    expect(
      await screen.findByText(`egress_${AGENT}_one_time_secret_abcdefghijklmnop`),
    ).toBeInTheDocument();
    expect(calls.find((call) => call.method === 'POST')?.body).toEqual({
      name: 'Private API agent',
    });
  });

  it('shows the connection ID operators must pin in an action definition', async () => {
    const connectionId = '0190b000-0000-7000-8000-000000000008';
    mockApi({
      [`GET /api/v1/workspaces/${WORKSPACE}/private-egress/agents`]: [
        200,
        [
          {
            id: AGENT,
            name: 'Private API agent',
            tokenSuffix: 'abcdefgh',
            revokedAt: null,
            lastSeenAt: '2026-12-05T00:00:00.000Z',
            online: true,
            createdAt: '2026-12-05T00:00:00.000Z',
          },
        ],
      ],
      [`GET /api/v1/workspaces/${WORKSPACE}/private-egress/connections`]: [
        200,
        [
          {
            id: connectionId,
            agentId: AGENT,
            agentName: 'Private API agent',
            name: 'Customer API',
            origin: 'https://api.internal.example',
            enabled: true,
            agentOnline: true,
            agentLastSeenAt: '2026-12-05T00:00:00.000Z',
            createdAt: '2026-12-05T00:00:00.000Z',
            updatedAt: '2026-12-05T00:00:00.000Z',
          },
        ],
      ],
    });
    renderSettings();

    expect(await screen.findByText(connectionId)).toBeInTheDocument();
  });
});
