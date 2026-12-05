// SPDX-License-Identifier: AGPL-3.0-only
import { Body, Controller, Get, Param, Post, Query } from '@nestjs/common';
import { createZodDto } from 'nestjs-zod';

import type {
  OutcomesDto,
  TaskQualityReport,
  TaskQualityRunDetail,
  TaskReviewDto,
  TaskReviewQueue,
  UsageReport,
} from '@app/shared';
import {
  outcomesQuerySchema,
  taskReviewInputSchema,
  taskReviewQuerySchema,
  usageQuerySchema,
} from '@app/shared';

import { asUserId, asWorkspaceId } from '../../db/ids';
import { CurrentPrincipal, RequireRole, SessionOnly, type Principal } from '../auth';
import { OutcomesService } from './outcomes.service';
import { TaskQualityService } from './task-quality.service';
import { UsageService } from './usage.service';

class UsageQueryDto extends createZodDto(usageQuerySchema) {}
class OutcomesQueryDto extends createZodDto(outcomesQuerySchema) {}
class TaskReviewInputDto extends createZodDto(taskReviewInputSchema) {}
class TaskReviewQueryDto extends createZodDto(taskReviewQuerySchema) {}

/** Per-day usage and spend for the reports page (spec §17.10). */
@RequireRole('agent')
@Controller('v1/workspaces/:workspaceId/usage')
export class UsageController {
  constructor(
    private readonly usage: UsageService,
    private readonly outcomes: OutcomesService,
    private readonly taskQuality: TaskQualityService,
  ) {}

  @Get()
  async report(
    @Param('workspaceId') workspaceId: string,
    @Query() query: UsageQueryDto,
  ): Promise<UsageReport> {
    return this.usage.report(asWorkspaceId(workspaceId), query);
  }

  @Get('outcomes')
  async outcomesReport(
    @Param('workspaceId') workspaceId: string,
    @Query() query: OutcomesQueryDto,
  ): Promise<OutcomesDto> {
    return this.outcomes.compute(asWorkspaceId(workspaceId), query);
  }

  @Get('task-quality')
  async taskQualityReport(
    @Param('workspaceId') workspaceId: string,
    @Query() query: OutcomesQueryDto,
  ): Promise<TaskQualityReport> {
    return this.taskQuality.report(asWorkspaceId(workspaceId), query);
  }

  @Get('task-quality/reviews')
  async taskReviewQueue(
    @Param('workspaceId') workspaceId: string,
    @Query() query: TaskReviewQueryDto,
  ): Promise<TaskReviewQueue> {
    return this.taskQuality.reviewQueue(asWorkspaceId(workspaceId), query);
  }

  @Get('task-quality/reviews/:runId/detail')
  async taskRunDetail(
    @Param('workspaceId') workspaceId: string,
    @Param('runId') runId: string,
  ): Promise<TaskQualityRunDetail> {
    return this.taskQuality.runDetail(asWorkspaceId(workspaceId), runId);
  }

  @SessionOnly()
  @Post('task-quality/reviews/:runId')
  async saveTaskReview(
    @Param('workspaceId') workspaceId: string,
    @Param('runId') runId: string,
    @Body() body: TaskReviewInputDto,
    @CurrentPrincipal() principal: Principal,
  ): Promise<TaskReviewDto> {
    return this.taskQuality.saveReview(
      asWorkspaceId(workspaceId),
      runId,
      asUserId(principal.userId),
      body,
    );
  }
}
