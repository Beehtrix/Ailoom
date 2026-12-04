// SPDX-License-Identifier: AGPL-3.0-only
import { createFileRoute } from '@tanstack/react-router';

import { BotProcedures } from '@/features/procedures/components/bot-procedures';

export const Route = createFileRoute('/_app/w/$workspaceId/bots/$botId/procedures')({
  component: function BotProceduresPage() {
    const { workspaceId, botId } = Route.useParams();
    return <BotProcedures workspaceId={workspaceId} botId={botId} />;
  },
});
