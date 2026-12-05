// SPDX-License-Identifier: AGPL-3.0-only
import { Body, Controller, Get, Param, Patch, Post, Query } from '@nestjs/common';
import { z } from 'zod';

import {
  createImprovementSuggestionSchema,
  improvementGroupLabelSchema,
  improvementGroupMoveSchema,
  improvementGroupReviewSchema,
  improvementGroupsQuerySchema,
  improvementSuggestionDecisionSchema,
  improvementSuggestionLinkSchema,
} from '@app/shared';

import { AppError } from '../../common/errors';
import { asWorkspaceId } from '../../db/ids';
import { CurrentPrincipal, RequireRole, SessionOnly, type Principal } from '../auth';
import { ImprovementsService } from './improvements.service';

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  throw new AppError('validation_failed', {
    details: result.error.issues.map((issue) => ({
      path: issue.path.map(String).join('.'),
      message: issue.message,
    })),
  });
}

@SessionOnly()
@Controller('v1/workspaces/:workspaceId/usage/improvements')
export class ImprovementsController {
  constructor(private readonly improvements: ImprovementsService) {}

  @Get('groups')
  @RequireRole('agent')
  groups(@Param('workspaceId') workspaceId: string, @Query() query: Record<string, unknown>) {
    return this.improvements.groups(
      asWorkspaceId(workspaceId),
      parse(improvementGroupsQuerySchema, query),
    );
  }

  @Patch('groups/:groupId')
  @RequireRole('agent')
  renameGroup(
    @CurrentPrincipal() principal: Principal,
    @Param('workspaceId') workspaceId: string,
    @Param('groupId') groupId: string,
    @Body() body: unknown,
  ) {
    return this.improvements.renameGroup(
      asWorkspaceId(workspaceId),
      groupId,
      parse(improvementGroupLabelSchema, body).label,
      principal.userId,
    );
  }

  @Post('groups/:groupId/members')
  @RequireRole('agent')
  moveIssue(
    @CurrentPrincipal() principal: Principal,
    @Param('workspaceId') workspaceId: string,
    @Param('groupId') groupId: string,
    @Body() body: unknown,
  ) {
    return this.improvements.moveIssue(
      asWorkspaceId(workspaceId),
      groupId,
      parse(improvementGroupMoveSchema, body),
      principal.userId,
    );
  }

  @Post('groups/:groupId/review')
  @RequireRole('agent')
  reviewGroup(
    @CurrentPrincipal() principal: Principal,
    @Param('workspaceId') workspaceId: string,
    @Param('groupId') groupId: string,
    @Body() body: unknown,
  ) {
    return this.improvements.reviewGroup(
      asWorkspaceId(workspaceId),
      groupId,
      parse(improvementGroupReviewSchema, body),
      principal.userId,
    );
  }

  @Post('groups/:groupId/suggestions')
  @RequireRole('agent')
  createSuggestion(
    @CurrentPrincipal() principal: Principal,
    @Param('workspaceId') workspaceId: string,
    @Param('groupId') groupId: string,
    @Body() body: unknown,
  ) {
    return this.improvements.createSuggestion(
      asWorkspaceId(workspaceId),
      groupId,
      parse(createImprovementSuggestionSchema, body),
      principal.userId,
    );
  }

  @Post('suggestions/:suggestionId/review')
  @RequireRole('admin')
  decideSuggestion(
    @CurrentPrincipal() principal: Principal,
    @Param('workspaceId') workspaceId: string,
    @Param('suggestionId') suggestionId: string,
    @Body() body: unknown,
  ) {
    return this.improvements.decideSuggestion(
      asWorkspaceId(workspaceId),
      suggestionId,
      parse(improvementSuggestionDecisionSchema, body),
      principal.userId,
    );
  }

  @Post('suggestions/:suggestionId/link')
  @RequireRole('admin')
  linkSuggestion(
    @CurrentPrincipal() principal: Principal,
    @Param('workspaceId') workspaceId: string,
    @Param('suggestionId') suggestionId: string,
    @Body() body: unknown,
  ) {
    return this.improvements.linkSuggestion(
      asWorkspaceId(workspaceId),
      suggestionId,
      parse(improvementSuggestionLinkSchema, body),
      principal.userId,
    );
  }
}
