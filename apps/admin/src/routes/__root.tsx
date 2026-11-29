// SPDX-License-Identifier: AGPL-3.0-only
import type { QueryClient } from '@tanstack/react-query';
import { createRootRouteWithContext, Link, Outlet } from '@tanstack/react-router';

import { Toaster } from '@/components/ui/sonner';
import { strings } from '@/strings';

export interface RouterContext {
  queryClient: QueryClient;
}

function NotFound() {
  return (
    <main className="standalone-page mx-auto flex min-h-[70svh] max-w-md flex-col items-center justify-center gap-4 p-8 text-center">
      <p className="mb-4">{strings.app.notFound}</p>
      <Link to="/" className="rounded-md text-foreground underline underline-offset-4">
        {strings.app.backHome}
      </Link>
    </main>
  );
}

export const Route = createRootRouteWithContext<RouterContext>()({
  component: () => (
    <>
      <Outlet />
      <Toaster />
    </>
  ),
  notFoundComponent: NotFound,
});
