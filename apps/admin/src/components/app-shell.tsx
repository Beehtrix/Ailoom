// SPDX-License-Identifier: AGPL-3.0-only
import { Link, useParams } from '@tanstack/react-router';
import { CircleUser, MessagesSquare } from 'lucide-react';
import type { ReactNode } from 'react';

import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useLogout } from '@/features/auth/api';
import { VerifyEmailBanner } from '@/features/auth/components/verify-email-banner';
import { NotificationBell } from '@/features/notifications/notification-bell';
import { strings } from '@/strings';
import type { MeResponse } from '@app/shared';

import { WorkspaceSwitcher } from './workspace-switcher';

/** The signed-in frame: product name, workspace switcher and the account menu. */
export function AppShell({ me, children }: { me: MeResponse; children: ReactNode }) {
  const logout = useLogout();
  const { workspaceId } = useParams({ strict: false });

  return (
    <div className="min-h-screen bg-background text-foreground">
      <a
        href="#main"
        className="sr-only fixed left-4 top-4 z-50 rounded-md border bg-card px-4 py-3 text-sm font-medium text-foreground shadow-md focus:not-sr-only"
      >
        {strings.app.skipToMain}
      </a>
      <header className="app-topbar sticky top-0 z-40 border-b">
        <div className="admin-page admin-gutters flex min-h-14 items-center gap-2 sm:gap-3">
          <Link
            to="/"
            className="app-wordmark shrink-0 rounded-sm text-base font-semibold tracking-[-0.025em]"
          >
            <MessagesSquare aria-hidden="true" className="size-5" />
            {strings.app.name}
          </Link>
          <span aria-hidden="true" className="brand-divider h-5 w-px shrink-0" />
          {me.memberships.length > 0 ? (
            <WorkspaceSwitcher memberships={me.memberships} currentId={workspaceId} />
          ) : null}
          <div className="ml-auto flex shrink-0 items-center gap-1">
            {workspaceId === undefined ? null : <NotificationBell workspaceId={workspaceId} />}
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="icon" aria-label={strings.nav.userMenu}>
                  <CircleUser aria-hidden="true" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-64">
                <DropdownMenuLabel>{me.email}</DropdownMenuLabel>
                <DropdownMenuSeparator />
                <DropdownMenuItem asChild>
                  <Link to="/account">{strings.nav.account}</Link>
                </DropdownMenuItem>
                <DropdownMenuItem asChild>
                  <Link to="/account/sessions">{strings.nav.sessions}</Link>
                </DropdownMenuItem>
                {me.isInstanceAdmin ? (
                  <DropdownMenuItem asChild>
                    <Link to="/instance">{strings.nav.instance}</Link>
                  </DropdownMenuItem>
                ) : null}
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  onSelect={() => {
                    logout.mutate(undefined, {
                      onSettled: () => {
                        window.location.assign('/login');
                      },
                    });
                  }}
                >
                  {strings.auth.logOut}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>
      </header>
      <main id="main" tabIndex={-1} className="min-w-0">
        <VerifyEmailBanner emailVerified={me.emailVerified} />
        {children}
      </main>
    </div>
  );
}
