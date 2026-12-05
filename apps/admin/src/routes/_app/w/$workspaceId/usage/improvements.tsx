// SPDX-License-Identifier: AGPL-3.0-only
import { createFileRoute } from '@tanstack/react-router';

import { ImprovementsReport } from '@/features/usage/components/improvements-report';

export const Route = createFileRoute('/_app/w/$workspaceId/usage/improvements')({
  component: function ImprovementsPage() {
    const { workspaceId } = Route.useParams();
    return <ImprovementsReport workspaceId={workspaceId} />;
  },
});
