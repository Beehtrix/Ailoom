// SPDX-License-Identifier: AGPL-3.0-only
import { createFileRoute } from '@tanstack/react-router';

import { DeleteAccount } from '@/features/account/components/delete-account';
import { MfaSettings } from '@/features/account/components/mfa-settings';
import { PasswordForm } from '@/features/account/components/password-form';
import { ProfileForm } from '@/features/account/components/profile-form';
import { useMe } from '@/features/auth/api';
import { strings } from '@/strings';

export const Route = createFileRoute('/_app/account/')({
  component: AccountPage,
});

function AccountPage() {
  const me = useMe().data;
  if (me === undefined || me === null) return null;
  return (
    <div className="standalone-page mx-auto max-w-4xl space-y-6 p-6 lg:py-10">
      <h1 className="page-heading">{strings.account.title}</h1>
      <ProfileForm me={me} />
      <PasswordForm />
      <MfaSettings />
      <DeleteAccount
        onDeleted={() => {
          window.location.assign('/login');
        }}
      />
    </div>
  );
}
