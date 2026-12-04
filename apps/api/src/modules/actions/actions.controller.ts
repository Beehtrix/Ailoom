// SPDX-License-Identifier: AGPL-3.0-only
import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
} from '@nestjs/common';

import type {
  CreateBotActionRequest,
  TestBotActionRequest,
  UpdateBotActionRequest,
} from '@app/shared';

import { asWorkspaceId } from '../../db/ids';
import { CurrentPrincipal, RequireRole, type Principal } from '../auth';
import { ActionRuntimeService } from './action-runtime.service';
import { ActionsService } from './actions.service';

@Controller('v1/workspaces/:workspaceId/bots/:botId/actions')
export class ActionsController {
  constructor(private readonly actions: ActionsService) {}

  @Get()
  @RequireRole('admin')
  list(@Param('workspaceId') workspaceId: string, @Param('botId') botId: string) {
    return this.actions.list(asWorkspaceId(workspaceId), botId);
  }

  @Get(':actionId')
  @RequireRole('admin')
  get(
    @Param('workspaceId') workspaceId: string,
    @Param('botId') botId: string,
    @Param('actionId') actionId: string,
  ) {
    return this.actions.get(asWorkspaceId(workspaceId), botId, actionId);
  }

  @Post()
  @RequireRole('admin')
  create(
    @CurrentPrincipal() principal: Principal,
    @Param('workspaceId') workspaceId: string,
    @Param('botId') botId: string,
    @Body() body: CreateBotActionRequest,
  ) {
    return this.actions.create(asWorkspaceId(workspaceId), botId, body, principal.userId);
  }

  @Patch(':actionId')
  @RequireRole('admin')
  update(
    @CurrentPrincipal() principal: Principal,
    @Param('workspaceId') workspaceId: string,
    @Param('botId') botId: string,
    @Param('actionId') actionId: string,
    @Body() body: UpdateBotActionRequest,
  ) {
    return this.actions.update(asWorkspaceId(workspaceId), botId, actionId, body, principal.userId);
  }

  @Post(':actionId/test')
  @RequireRole('admin')
  test(
    @CurrentPrincipal() principal: Principal,
    @Param('workspaceId') workspaceId: string,
    @Param('botId') botId: string,
    @Param('actionId') actionId: string,
    @Body() body: TestBotActionRequest,
  ) {
    return this.actions.test(asWorkspaceId(workspaceId), botId, actionId, body, principal.userId);
  }

  @Delete(':actionId')
  @RequireRole('admin')
  @HttpCode(HttpStatus.NO_CONTENT)
  async remove(
    @CurrentPrincipal() principal: Principal,
    @Param('workspaceId') workspaceId: string,
    @Param('botId') botId: string,
    @Param('actionId') actionId: string,
  ): Promise<void> {
    await this.actions.remove(asWorkspaceId(workspaceId), botId, actionId, principal.userId);
  }
}

@Controller('v1/workspaces/:workspaceId/action-runs')
export class ActionRunsController {
  constructor(private readonly runtime: ActionRuntimeService) {}

  @Get(':runId')
  @RequireRole('agent')
  get(@Param('workspaceId') workspaceId: string, @Param('runId') runId: string) {
    return this.runtime.getRun(asWorkspaceId(workspaceId), runId);
  }

  @Patch(':runId/approval')
  @RequireRole('agent')
  async approve(
    @CurrentPrincipal() principal: Principal,
    @Param('workspaceId') workspaceId: string,
    @Param('runId') runId: string,
    @Body() body: { approved: boolean },
  ) {
    const decided = await this.runtime.decideApproval(
      asWorkspaceId(workspaceId),
      runId,
      principal.userId,
      body.approved,
    );
    return body.approved && decided.status === 'ready'
      ? this.runtime.executeRun(asWorkspaceId(workspaceId), runId)
      : decided;
  }
}

@Controller('v1/workspaces/:workspaceId/actions/control')
export class WorkspaceActionControlController {
  constructor(private readonly actions: ActionsService) {}

  @Get()
  @RequireRole('admin')
  get(@Param('workspaceId') workspaceId: string) {
    return this.actions.control(asWorkspaceId(workspaceId));
  }

  @Patch()
  @RequireRole('admin')
  set(
    @CurrentPrincipal() principal: Principal,
    @Param('workspaceId') workspaceId: string,
    @Body() body: { enabled: boolean },
  ) {
    return this.actions.setControl(asWorkspaceId(workspaceId), body.enabled, principal.userId);
  }
}
