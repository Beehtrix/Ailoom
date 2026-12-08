// SPDX-License-Identifier: AGPL-3.0-only
import { Body, Controller, Get, Param, Post, Query, Res } from '@nestjs/common';
import type { NodeResponse } from '@nestjs/platform-node';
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

import { csvRow } from '../../common/csv';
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

  @Get('export')
  async export(
    @Param('workspaceId') workspaceId: string,
    @Query() query: UsageQueryDto,
    @Res() response: NodeResponse,
  ): Promise<void> {
    const report = await this.usage.report(asWorkspaceId(workspaceId), query);
    response.statusCode = 200;
    response.setHeader('Content-Type', 'text/csv; charset=utf-8');
    response.setHeader(
      'Content-Disposition',
      `attachment; filename="ailoom-usage-${query.from}-to-${query.to}.csv"`,
    );
    response.setHeader('Cache-Control', 'private, no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.write('\uFEFF');
    response.write(
      csvRow([
        'day',
        'conversations',
        'visitor_messages',
        'ai_messages',
        'escalations',
        'input_tokens',
        'output_tokens',
        'embedding_tokens',
        'cost_usd',
      ]),
    );
    for (const day of report.days) {
      response.write(
        csvRow([
          day.day,
          day.conversations,
          day.visitorMessages,
          day.aiMessages,
          day.escalations,
          day.inputTokens,
          day.outputTokens,
          day.embeddingTokens,
          day.costUsd,
        ]),
      );
    }
    response.write(
      csvRow([
        'TOTAL',
        report.totals.conversations,
        report.totals.visitorMessages,
        report.totals.aiMessages,
        report.totals.escalations,
        report.totals.inputTokens,
        report.totals.outputTokens,
        report.totals.embeddingTokens,
        report.totals.costUsd,
      ]),
    );
    response.end();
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
