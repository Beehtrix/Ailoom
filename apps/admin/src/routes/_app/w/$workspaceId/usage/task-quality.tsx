// SPDX-License-Identifier: AGPL-3.0-only
import { createFileRoute } from '@tanstack/react-router';

import { TaskQualityReport } from '@/features/usage/components/task-quality-report';

export const Route = createFileRoute('/_app/w/$workspaceId/usage/task-quality')({
  component: function TaskQualityPage() {
    const { workspaceId } = Route.useParams();
    return <TaskQualityReport workspaceId={workspaceId} />;
  },
});
