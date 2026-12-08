// SPDX-License-Identifier: AGPL-3.0-only
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { WorkspaceRoleProvider } from '@/components/role-gate';
import { strings } from '@/strings';
import { mockApi } from '@/test/fetch';
import { renderWithQuery } from '@/test/render';
import type { ConversationDetail } from '@app/shared';

import { ContactSidebar } from './contact-sidebar';

const contact: ConversationDetail['contact'] = {
  id: 'ct1',
  name: 'Ada',
  email: 'ada@example.com',
  externalId: null,
  identityVerifiedEmail: null,
  identityVerifiedAt: null,
  identityVerificationMethod: null,
  identityAssertionExpiresAt: null,
  attributes: {},
  firstSeenAt: '2026-11-15T10:00:00Z',
  lastSeenAt: '2026-11-15T10:02:00Z',
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe('ContactSidebar privacy controls', () => {
  it('lets an administrator confirm erasure and returns to the inbox', async () => {
    const onErased = vi.fn();
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    const calls = mockApi({ 'DELETE /api/v1/workspaces/ws/contacts/ct1': [204] });
    renderWithQuery(
      // eslint-disable-next-line jsx-a11y/aria-role -- This prop is the workspace role context.
      <WorkspaceRoleProvider role="admin">
        <ContactSidebar
          workspaceId="ws"
          contact={contact}
          history={[]}
          crmLinks={[]}
          onErased={onErased}
        />
      </WorkspaceRoleProvider>,
    );

    await userEvent.click(
      screen.getByRole('button', { name: strings.conversations.detail.eraseContact }),
    );

    await waitFor(() => {
      expect(onErased).toHaveBeenCalledOnce();
    });
    expect(confirm).toHaveBeenCalledWith(strings.conversations.detail.confirmEraseContact);
    expect(calls.at(-1)).toMatchObject({
      method: 'DELETE',
      url: '/api/v1/workspaces/ws/contacts/ct1',
    });
  });

  it('does not expose the destructive control to agents', () => {
    renderWithQuery(
      // eslint-disable-next-line jsx-a11y/aria-role -- This prop is the workspace role context.
      <WorkspaceRoleProvider role="agent">
        <ContactSidebar
          workspaceId="ws"
          contact={contact}
          history={[]}
          crmLinks={[]}
          onErased={vi.fn()}
        />
      </WorkspaceRoleProvider>,
    );

    expect(
      screen.queryByRole('button', { name: strings.conversations.detail.eraseContact }),
    ).not.toBeInTheDocument();
  });
});
