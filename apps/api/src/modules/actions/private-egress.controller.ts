// SPDX-License-Identifier: AGPL-3.0-only
import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
} from '@nestjs/common';

import { asWorkspaceId } from '../../db/ids';
import { CurrentPrincipal, Public, RequireRole, type Principal } from '../auth';
import { PrivateEgressService } from './private-egress.service';

@Controller('v1/workspaces/:workspaceId/private-egress')
export class PrivateEgressAdminController {
  constructor(private readonly egress: PrivateEgressService) {}

  @Get('agents')
  @RequireRole('admin')
  agents(@Param('workspaceId') workspaceId: string) {
    return this.egress.listAgents(asWorkspaceId(workspaceId));
  }

  @Post('agents')
  @RequireRole('admin')
  @HttpCode(HttpStatus.CREATED)
  createAgent(
    @CurrentPrincipal() principal: Principal,
    @Param('workspaceId') workspaceId: string,
    @Body() body: { name: unknown },
  ) {
    return this.egress.createAgent(asWorkspaceId(workspaceId), principal.userId, body.name);
  }

  @Post('agents/:agentId/rotate-token')
  @RequireRole('admin')
  rotateToken(
    @CurrentPrincipal() principal: Principal,
    @Param('workspaceId') workspaceId: string,
    @Param('agentId') agentId: string,
  ) {
    return this.egress.rotateAgentToken(asWorkspaceId(workspaceId), principal.userId, agentId);
  }

  @Post('agents/:agentId/revoke')
  @RequireRole('admin')
  @HttpCode(HttpStatus.NO_CONTENT)
  async revokeAgent(
    @CurrentPrincipal() principal: Principal,
    @Param('workspaceId') workspaceId: string,
    @Param('agentId') agentId: string,
  ): Promise<void> {
    await this.egress.revokeAgent(asWorkspaceId(workspaceId), principal.userId, agentId);
  }

  @Get('connections')
  @RequireRole('admin')
  connections(@Param('workspaceId') workspaceId: string) {
    return this.egress.listConnections(asWorkspaceId(workspaceId));
  }

  @Post('connections')
  @RequireRole('admin')
  @HttpCode(HttpStatus.CREATED)
  createConnection(
    @CurrentPrincipal() principal: Principal,
    @Param('workspaceId') workspaceId: string,
    @Body() body: { agentId: string; name: string; origin: string },
  ) {
    return this.egress.createConnection(asWorkspaceId(workspaceId), principal.userId, body);
  }

  @Patch('connections/:connectionId')
  @RequireRole('admin')
  setConnectionEnabled(
    @CurrentPrincipal() principal: Principal,
    @Param('workspaceId') workspaceId: string,
    @Param('connectionId') connectionId: string,
    @Body() body: { enabled: boolean },
  ) {
    return this.egress.setConnectionEnabled(
      asWorkspaceId(workspaceId),
      principal.userId,
      connectionId,
      body.enabled,
    );
  }
}

/** Private network workers use a revocable workspace token; no browser session is accepted here. */
@Public()
@Controller('v1/private-egress/agent')
export class PrivateEgressAgentController {
  constructor(private readonly egress: PrivateEgressService) {}

  @Post('jobs/claim')
  @HttpCode(HttpStatus.OK)
  async claim(@Headers('authorization') authorization: string | undefined) {
    return { job: await this.egress.claimJob(authorization) };
  }

  @Post('jobs/:jobId/complete')
  @HttpCode(HttpStatus.NO_CONTENT)
  async complete(
    @Headers('authorization') authorization: string | undefined,
    @Param('jobId') jobId: string,
    @Body() body: unknown,
  ): Promise<void> {
    await this.egress.completeJob(authorization, jobId, body);
  }

  @Post('jobs/:jobId/fail')
  @HttpCode(HttpStatus.NO_CONTENT)
  async fail(
    @Headers('authorization') authorization: string | undefined,
    @Param('jobId') jobId: string,
    @Body() body: { code: string },
  ): Promise<void> {
    await this.egress.failJob(authorization, jobId, body.code);
  }
}
