// SPDX-License-Identifier: AGPL-3.0-only
import { Button } from '@/components/ui/button';
import { strings } from '@/strings';
import type { VisitorBlockStatus } from '@app/shared';

import { useSetVisitorBlock } from '../api';

export function VisitorBlockControls({
  workspaceId,
  conversationId,
  status,
}: {
  workspaceId: string;
  conversationId: string;
  status: VisitorBlockStatus;
}) {
  const update = useSetVisitorBlock(workspaceId, conversationId);
  return (
    <section className="space-y-2" aria-label={strings.conversations.detail.visitorAccess}>
      <p className="text-xs font-semibold">{strings.conversations.detail.visitorAccess}</p>
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          variant={status.visitor ? 'destructive' : 'outline'}
          disabled={update.isPending}
          onClick={() => {
            update.mutate({ target: 'visitor', blocked: !status.visitor });
          }}
        >
          {status.visitor
            ? strings.conversations.detail.unblockVisitor
            : strings.conversations.detail.blockVisitor}
        </Button>
        <Button
          size="sm"
          variant={status.ip ? 'destructive' : 'outline'}
          disabled={!status.ipAvailable || update.isPending}
          onClick={() => {
            update.mutate({ target: 'ip', blocked: !status.ip });
          }}
        >
          {status.ip
            ? strings.conversations.detail.unblockVisitorIp
            : strings.conversations.detail.blockVisitorIp}
        </Button>
      </div>
      <p className="max-w-72 text-xs text-muted-foreground">
        {strings.conversations.detail.visitorBlockHint}
      </p>
      <p className="max-w-72 text-xs text-muted-foreground">
        {status.ipAvailable
          ? strings.conversations.detail.ipBlockHint
          : strings.conversations.detail.ipUnavailable}
      </p>
      {update.isError ? (
        <p role="alert" className="text-xs text-destructive">
          {strings.conversations.detail.visitorBlockFailed}
        </p>
      ) : null}
    </section>
  );
}
