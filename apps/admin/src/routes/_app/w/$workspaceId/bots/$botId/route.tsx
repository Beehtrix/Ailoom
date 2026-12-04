// SPDX-License-Identifier: AGPL-3.0-only
import { createFileRoute, Link, Outlet } from '@tanstack/react-router';
import {
  BookOpen,
  Bot,
  Braces,
  Code,
  FlaskConical,
  MessageSquare,
  Palette,
  Settings2,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Zap,
  Workflow,
} from 'lucide-react';

import { useBot } from '@/features/bots/api';
import { strings } from '@/strings';

export const Route = createFileRoute('/_app/w/$workspaceId/bots/$botId')({
  component: function BotLayout() {
    const { workspaceId, botId } = Route.useParams();
    const bot = useBot(workspaceId, botId);
    const tabs = [
      ['/w/$workspaceId/bots/$botId/general', strings.bots.tabs.general],
      ['/w/$workspaceId/bots/$botId/model', strings.bots.tabs.model],
      ['/w/$workspaceId/bots/$botId/knowledge', strings.bots.tabs.knowledge],
      ['/w/$workspaceId/bots/$botId/tools', strings.bots.tabs.tools],
      ['/w/$workspaceId/bots/$botId/actions', strings.actions.title],
      ['/w/$workspaceId/bots/$botId/procedures', strings.procedures.title],
      ['/w/$workspaceId/bots/$botId/playground', strings.bots.tabs.playground],
      ['/w/$workspaceId/bots/$botId/evaluate', strings.bots.tabs.evaluate],
      ['/w/$workspaceId/bots/$botId/appearance', strings.bots.tabs.appearance],
      ['/w/$workspaceId/bots/$botId/interactions', strings.bots.tabs.interactions],
      ['/w/$workspaceId/bots/$botId/behavior', strings.bots.tabs.behavior],
      ['/w/$workspaceId/bots/$botId/instructions', strings.bots.tabs.instructions],
      ['/w/$workspaceId/bots/$botId/install', strings.bots.tabs.install],
    ] as const;

    const icons = [
      Bot,
      Sparkles,
      BookOpen,
      Braces,
      Zap,
      Workflow,
      MessageSquare,
      FlaskConical,
      Palette,
      SlidersHorizontal,
      ShieldCheck,
      Settings2,
      Code,
    ];

    return (
      <div className="space-y-6">
        <header className="flex min-w-0 flex-wrap items-start justify-between gap-4 border-b pb-6">
          <div className="min-w-0 space-y-1">
            <h1 className="ledger-heading break-words text-3xl">
              {bot.data?.name ?? strings.bots.title}
            </h1>
            {bot.data === undefined ? null : (
              <div className="flex min-w-0 flex-wrap gap-x-4 gap-y-1 text-sm text-muted-foreground">
                <span className="break-words">
                  {strings.bots.chatModel}: {bot.data.chatModel}
                </span>
                <span className="break-words">
                  {strings.bots.embeddingModel}: {bot.data.embeddingModel}
                </span>
              </div>
            )}
          </div>
          <Link
            to="/w/$workspaceId/bots"
            params={{ workspaceId }}
            className="inline-flex min-h-10 shrink-0 items-center rounded-sm text-sm font-medium text-highlight underline underline-offset-4 hover:text-foreground"
          >
            {strings.bots.title}
          </Link>
        </header>
        <div className="admin-split">
          <nav aria-label={strings.bots.title} className="admin-section-nav">
            {tabs.map(([to, label], index) => {
              const Icon = icons[index] ?? Bot;
              return (
                <Link
                  key={to}
                  to={to}
                  params={{ workspaceId, botId }}
                  className="admin-section-link"
                  activeProps={{ 'aria-current': 'page' }}
                >
                  <Icon aria-hidden="true" className="size-4 shrink-0" />
                  {label}
                </Link>
              );
            })}
          </nav>
          <div className="admin-section-main min-w-0">
            <Outlet />
          </div>
        </div>
      </div>
    );
  },
});
