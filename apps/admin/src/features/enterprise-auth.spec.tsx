// SPDX-License-Identifier: AGPL-3.0-only
import { fireEvent, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';

import { WorkspaceRoleProvider } from '@/components/role-gate';
import { mockApi } from '@/test/fetch';
import { renderWithQuery } from '@/test/render';

import { EnterpriseAuthSettings } from './enterprise-auth/components/enterprise-auth-settings';

const WORKSPACE = '0190b000-0000-7000-8000-000000000003';

function renderSettings() {
  return renderWithQuery(
    // eslint-disable-next-line jsx-a11y/aria-role -- this is the workspace role context, not an ARIA role
    <WorkspaceRoleProvider role="admin">
      <EnterpriseAuthSettings workspaceId={WORKSPACE} />
    </WorkspaceRoleProvider>,
  );
}

describe('EnterpriseAuthSettings', () => {
  it('validates JSON before sending a configuration change', async () => {
    const calls = mockApi({
      [`GET /api/v1/workspaces/${WORKSPACE}/sso`]: [
        200,
        { configured: false, enabled: false, provider: null },
      ],
      [`GET /api/v1/workspaces/${WORKSPACE}/scim`]: [200, { configured: false, suffix: null }],
    });
    renderSettings();

    const editor = await screen.findByLabelText('SSO configuration JSON');
    await userEvent.clear(editor);
    fireEvent.change(editor, { target: { value: '{broken json' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save SSO configuration' }));

    expect(await screen.findByText('Enter valid JSON before saving.')).toBeInTheDocument();
    expect(calls.filter((call) => call.method === 'PUT')).toHaveLength(0);
  });

  it('sends parsed provider settings and shows a rotated SCIM secret once', async () => {
    const calls = mockApi({
      [`GET /api/v1/workspaces/${WORKSPACE}/sso`]: [
        200,
        { configured: false, enabled: false, provider: null },
      ],
      [`GET /api/v1/workspaces/${WORKSPACE}/scim`]: [200, { configured: false, suffix: null }],
      [`PUT /api/v1/workspaces/${WORKSPACE}/sso`]: ({ body }) => [
        200,
        { configured: true, enabled: true, provider: (body as { provider: string }).provider },
      ],
      [`POST /api/v1/workspaces/${WORKSPACE}/scim-token`]: [200, { token: 'scim_one_time_secret' }],
    });
    renderSettings();

    const editor = await screen.findByLabelText('SSO configuration JSON');
    const config = {
      provider: 'oidc',
      enabled: true,
      issuer: 'https://id.example.com',
      clientId: 'ailoom',
      clientSecret: 'secret',
      allowedDomains: ['example.com'],
      roleMapping: { support: 'agent' },
    };
    fireEvent.change(editor, { target: { value: JSON.stringify(config) } });
    await userEvent.click(screen.getByRole('button', { name: 'Save SSO configuration' }));
    expect(await screen.findByText('SSO configuration saved.')).toBeInTheDocument();
    expect(calls.find((call) => call.method === 'PUT')?.body).toEqual(config);

    await userEvent.click(screen.getByRole('button', { name: 'Generate SCIM token' }));
    expect(await screen.findByText('scim_one_time_secret')).toBeInTheDocument();
    expect(
      screen.getByText('Copy this token now. AiLoom will not show it again.'),
    ).toBeInTheDocument();
  });
});
