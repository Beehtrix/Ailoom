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
  Query,
} from '@nestjs/common';
import { z } from 'zod';

import { AppError } from '../../common/errors';
import { asWorkspaceId } from '../../db/ids';
import { CurrentPrincipal, RequireApiKeyScope, RequireRole, type Principal } from '../auth';
import { ProcedureRuntimeService } from './procedure-runtime.service';
import { ProceduresService } from './procedures.service';

function parseBody<T>(schema: z.ZodType<T>, body: unknown): T {
  const parsed = schema.safeParse(body);
  if (!parsed.success) throw new AppError('validation_failed');
  return parsed.data;
}

const enabledBodySchema = z.object({ enabled: z.boolean() });
const versionBodySchema = z.object({ version: z.number().int().positive() });
const approvalBodySchema = z.object({ approved: z.boolean() });
const cancelBodySchema = z.object({ reason: z.string().trim().min(1).max(100).optional() });
const externalEventBodySchema = z.object({
  runId: z.uuid(),
  eventId: z.string().trim().min(1).max(200),
  eventType: z
    .string()
    .trim()
    .regex(/^[a-z][a-z0-9_.-]{1,79}$/),
});

@Controller('v1/workspaces/:workspaceId/bots/:botId/procedures')
export class ProceduresController {
  constructor(private readonly procedures: ProceduresService) {}

  @Get()
  @RequireRole('admin')
  list(@Param('workspaceId') workspaceId: string, @Param('botId') botId: string) {
    return this.procedures.list(asWorkspaceId(workspaceId), botId);
  }

  @Post()
  @RequireRole('admin')
  create(
    @CurrentPrincipal() principal: Principal,
    @Param('workspaceId') workspaceId: string,
    @Param('botId') botId: string,
    @Body() body: unknown,
  ) {
    return this.procedures.create(asWorkspaceId(workspaceId), botId, body, principal.userId);
  }

  @Get('control')
  @RequireRole('admin')
  control(@Param('workspaceId') workspaceId: string, @Param('botId') botId: string) {
    return this.procedures.control(asWorkspaceId(workspaceId), botId);
  }

  @Patch('control')
  @RequireRole('admin')
  setControl(
    @CurrentPrincipal() principal: Principal,
    @Param('workspaceId') workspaceId: string,
    @Param('botId') botId: string,
    @Body() input: unknown,
  ) {
    const body = parseBody(enabledBodySchema, input);
    return this.procedures.setControl(
      asWorkspaceId(workspaceId),
      botId,
      body.enabled,
      principal.userId,
    );
  }

  @Get(':procedureId')
  @RequireRole('admin')
  get(
    @Param('workspaceId') workspaceId: string,
    @Param('botId') botId: string,
    @Param('procedureId') procedureId: string,
  ) {
    return this.procedures.get(asWorkspaceId(workspaceId), botId, procedureId);
  }

  @Post(':procedureId/simulate')
  @RequireRole('admin')
  simulateDraft(
    @CurrentPrincipal() principal: Principal,
    @Param('workspaceId') workspaceId: string,
    @Param('botId') botId: string,
    @Param('procedureId') procedureId: string,
  ) {
    return this.procedures.simulateDraft(
      asWorkspaceId(workspaceId),
      botId,
      procedureId,
      principal.userId,
    );
  }

  @Patch(':procedureId/draft')
  @RequireRole('admin')
  saveDraft(
    @CurrentPrincipal() principal: Principal,
    @Param('workspaceId') workspaceId: string,
    @Param('botId') botId: string,
    @Param('procedureId') procedureId: string,
    @Body() body: unknown,
  ) {
    return this.procedures.saveDraft(
      asWorkspaceId(workspaceId),
      botId,
      procedureId,
      body,
      principal.userId,
    );
  }

  @Post(':procedureId/publish')
  @RequireRole('admin')
  publish(
    @CurrentPrincipal() principal: Principal,
    @Param('workspaceId') workspaceId: string,
    @Param('botId') botId: string,
    @Param('procedureId') procedureId: string,
  ) {
    return this.procedures.publish(
      asWorkspaceId(workspaceId),
      botId,
      procedureId,
      principal.userId,
    );
  }

  @Post(':procedureId/restore')
  @RequireRole('admin')
  restore(
    @CurrentPrincipal() principal: Principal,
    @Param('workspaceId') workspaceId: string,
    @Param('botId') botId: string,
    @Param('procedureId') procedureId: string,
    @Body() input: unknown,
  ) {
    const body = parseBody(versionBodySchema, input);
    return this.procedures.restore(
      asWorkspaceId(workspaceId),
      botId,
      procedureId,
      body.version,
      principal.userId,
    );
  }

  @Get(':procedureId/diff')
  @RequireRole('admin')
  diff(
    @Param('workspaceId') workspaceId: string,
    @Param('botId') botId: string,
    @Param('procedureId') procedureId: string,
    @Query('from') from: string,
    @Query('to') to: string,
  ) {
    const fromVersion = Number(from);
    const toVersion = Number(to);
    if (
      !Number.isInteger(fromVersion) ||
      fromVersion < 1 ||
      !Number.isInteger(toVersion) ||
      toVersion < 1
    ) {
      throw new AppError('validation_failed');
    }
    return this.procedures.diff(
      asWorkspaceId(workspaceId),
      botId,
      procedureId,
      fromVersion,
      toVersion,
    );
  }

  @Patch(':procedureId/enabled')
  @RequireRole('admin')
  setEnabled(
    @CurrentPrincipal() principal: Principal,
    @Param('workspaceId') workspaceId: string,
    @Param('botId') botId: string,
    @Param('procedureId') procedureId: string,
    @Body() input: unknown,
  ) {
    const body = parseBody(enabledBodySchema, input);
    return this.procedures.setEnabled(
      asWorkspaceId(workspaceId),
      botId,
      procedureId,
      body.enabled,
      principal.userId,
    );
  }

  @Delete(':procedureId')
  @RequireRole('admin')
  @HttpCode(HttpStatus.NO_CONTENT)
  remove(
    @CurrentPrincipal() principal: Principal,
    @Param('workspaceId') workspaceId: string,
    @Param('botId') botId: string,
    @Param('procedureId') procedureId: string,
  ): Promise<void> {
    return this.procedures.remove(asWorkspaceId(workspaceId), botId, procedureId, principal.userId);
  }
}

@Controller('v1/workspaces/:workspaceId/procedure-runs')
@RequireRole('agent')
export class ProcedureRunsController {
  constructor(private readonly runtime: ProcedureRuntimeService) {}

  @Get()
  list(@Param('workspaceId') workspaceId: string, @Query('conversationId') conversationId: string) {
    if (!z.uuid().safeParse(conversationId).success) throw new AppError('validation_failed');
    return this.runtime.listRuns(asWorkspaceId(workspaceId), conversationId);
  }

  @Post('events')
  @RequireApiKeyScope('procedures:write')
  @HttpCode(HttpStatus.ACCEPTED)
  async externalEvent(@Param('workspaceId') workspaceId: string, @Body() input: unknown) {
    const body = parseBody(externalEventBodySchema, input);
    await this.runtime.enqueueExternalEvent({
      workspaceId: asWorkspaceId(workspaceId),
      ...body,
    });
    return { accepted: true };
  }

  @Get(':runId')
  get(@Param('workspaceId') workspaceId: string, @Param('runId') runId: string) {
    return this.runtime.getRun(asWorkspaceId(workspaceId), runId);
  }

  @Post(':runId/pause')
  pause(
    @CurrentPrincipal() principal: Principal,
    @Param('workspaceId') workspaceId: string,
    @Param('runId') runId: string,
  ) {
    return this.runtime.pauseRun(asWorkspaceId(workspaceId), runId, principal.userId);
  }

  @Post(':runId/resume')
  resume(
    @CurrentPrincipal() principal: Principal,
    @Param('workspaceId') workspaceId: string,
    @Param('runId') runId: string,
  ) {
    return this.runtime.resumeRun(asWorkspaceId(workspaceId), runId, principal.userId);
  }

  @Post(':runId/complete')
  complete(
    @CurrentPrincipal() principal: Principal,
    @Param('workspaceId') workspaceId: string,
    @Param('runId') runId: string,
  ) {
    return this.runtime.completeRun(asWorkspaceId(workspaceId), runId, principal.userId);
  }

  @Post(':runId/cancel')
  cancel(
    @CurrentPrincipal() principal: Principal,
    @Param('workspaceId') workspaceId: string,
    @Param('runId') runId: string,
    @Body() input: unknown,
  ) {
    const body = parseBody(cancelBodySchema, input);
    return this.runtime.cancelRun(asWorkspaceId(workspaceId), runId, principal.userId, body.reason);
  }

  @Patch(':runId/approval')
  decideApproval(
    @CurrentPrincipal() principal: Principal,
    @Param('workspaceId') workspaceId: string,
    @Param('runId') runId: string,
    @Body() input: unknown,
  ) {
    const body = parseBody(approvalBodySchema, input);
    return this.runtime.decideApproval(
      asWorkspaceId(workspaceId),
      runId,
      principal.userId,
      body.approved,
    );
  }
}
