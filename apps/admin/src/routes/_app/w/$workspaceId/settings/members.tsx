// SPDX-License-Identifier: AGPL-3.0-only
import { createFileRoute } from '@tanstack/react-router';

import { useMe } from '@/features/auth/api';
import { MembersPanel } from '@/features/members/components/members-panel';
import { strings } from '@/strings';

export const Route = createFileRoute('/_app/w/$workspaceId/settings/members')({
  component: MembersPage,
});

function MembersPage() {
  const { workspaceId } = Route.useParams();
  const me = useMe().data;
  if (me === undefined || me === null) return null;
  return (
    <section className="space-y-6">
      <h2 className="text-xl font-semibold">{strings.nav.members}</h2>
      <MembersPanel workspaceId={workspaceId} currentUserId={me.id} />
    </section>
  );
}
