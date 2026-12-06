// SPDX-License-Identifier: AGPL-3.0-only
import { createFileRoute } from '@tanstack/react-router';

import { RoleGate } from '@/components/role-gate';
import { EnterpriseAuthSettings } from '@/features/enterprise-auth/components/enterprise-auth-settings';

export const Route = createFileRoute('/_app/w/$workspaceId/settings/enterprise-auth')({
  component: EnterpriseAuthPage,
});

function EnterpriseAuthPage() {
  const { workspaceId } = Route.useParams();
  return (
    <RoleGate min="admin">
      <EnterpriseAuthSettings workspaceId={workspaceId} />
    </RoleGate>
  );
}
