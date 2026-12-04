// SPDX-License-Identifier: AGPL-3.0-only
import { Controller, HttpCode, HttpStatus, Param, Post } from '@nestjs/common';

import { asBotId, asContactId, asWorkspaceId } from '../../db/ids';
import { ActionRuntimeService } from '../actions';
import { Public } from '../auth';
import { CurrentVisitor } from './current-visitor.decorator';
import type { CurrentVisitorData } from './widget-rate-limits';

@Public()
@Controller('widget/v1/action-runs')
export class WidgetActionsController {
  constructor(private readonly actions: ActionRuntimeService) {}

  @Post(':runId/confirm')
  @HttpCode(HttpStatus.OK)
  async confirm(@CurrentVisitor() visitor: CurrentVisitorData, @Param('runId') runId: string) {
    const workspaceId = asWorkspaceId(visitor.claims.workspaceId);
    const confirmed = await this.actions.confirmRun(
      workspaceId,
      runId,
      asContactId(visitor.claims.contactId),
      asBotId(visitor.claims.botId),
    );
    return confirmed.status === 'ready' ? this.actions.executeRun(workspaceId, runId) : confirmed;
  }
}
