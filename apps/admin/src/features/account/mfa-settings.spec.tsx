// SPDX-License-Identifier: AGPL-3.0-only
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';

import { strings } from '@/strings';
import { mockApi } from '@/test/fetch';
import { renderWithQuery } from '@/test/render';

import { MfaSettings } from './components/mfa-settings';

describe('MfaSettings', () => {
  it('allows disabling MFA with either the authenticator or a recovery code', async () => {
    mockApi({ 'GET /api/v1/auth/mfa': [200, { enabled: true }] });
    renderWithQuery(<MfaSettings />);

    expect(await screen.findByLabelText(strings.auth.authenticatorCode)).toHaveAttribute(
      'inputmode',
      'numeric',
    );
    await userEvent.click(screen.getByRole('button', { name: strings.auth.useRecoveryCode }));

    expect(screen.getByLabelText(strings.auth.recoveryCode)).toHaveAttribute('inputmode', 'text');
    expect(screen.getByRole('button', { name: strings.auth.useAuthenticator })).toBeInTheDocument();
  });
});
