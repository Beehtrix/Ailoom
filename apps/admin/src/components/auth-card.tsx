// SPDX-License-Identifier: AGPL-3.0-only
import { BookOpen, MessagesSquare, Users } from 'lucide-react';
import type { ReactNode } from 'react';

import { Card, CardContent, CardFooter, CardHeader, CardTitle } from '@/components/ui/card';
import { strings } from '@/strings';

/** The centered card every signed-out page uses. */
export function AuthCard({
  title,
  children,
  footer,
}: {
  title: string;
  children: ReactNode;
  footer?: ReactNode;
}) {
  return (
    <main className="auth-shell">
      <div className="auth-layout">
        <aside className="auth-brand" aria-label={strings.app.name}>
          <div className="auth-wordmark">
            <MessagesSquare aria-hidden="true" />
            <span>{strings.app.name}</span>
          </div>
          <div className="auth-brand-content">
            <p className="auth-brand-title">
              Knowledge.
              <br />
              Conversations.
              <br />
              Your team.
            </p>
            <p className="auth-brand-description">
              Self-hosted AI customer support with a shared human inbox.
            </p>
          </div>
          <div className="auth-workflow" aria-hidden="true">
            <span>
              <BookOpen />
              Knowledge
            </span>
            <span>
              <MessagesSquare />
              Answers
            </span>
            <span>
              <Users />
              Handoffs
            </span>
          </div>
        </aside>
        <div className="auth-form-region">
          <div className="auth-mobile-brand">
            <MessagesSquare aria-hidden="true" />
            {strings.app.name}
          </div>
          <Card className="auth-card w-full p-0">
            <CardHeader>
              <CardTitle>
                <h1 className="text-2xl">{title}</h1>
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">{children}</CardContent>
            {footer === undefined ? null : (
              <CardFooter className="flex flex-col gap-2 text-sm">{footer}</CardFooter>
            )}
          </Card>
        </div>
      </div>
    </main>
  );
}
