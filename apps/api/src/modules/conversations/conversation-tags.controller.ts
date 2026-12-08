// SPDX-License-Identifier: AGPL-3.0-only
import { Body, Controller, Param, Patch } from '@nestjs/common';
import { createZodDto } from 'nestjs-zod';

import type { ConversationTagsResponse } from '@app/shared';
import { conversationTagsRequestSchema } from '@app/shared';

import { AppError } from '../../common/errors';
import { asWorkspaceId } from '../../db/ids';
import { CurrentPrincipal, RequireRole, SessionOnly, type Principal } from '../auth';
import { ConversationTagsService } from './conversation-tags.service';

class ConversationTagsDto extends createZodDto(conversationTagsRequestSchema) {}

@RequireRole('agent')
@Controller('v1/workspaces/:workspaceId/conversations/:conversationId/tags')
export class ConversationTagsController {
  constructor(private readonly tags: ConversationTagsService) {}

  @SessionOnly()
  @Patch()
  async update(
    @CurrentPrincipal() principal: Principal,
    @Param('conversationId') conversationId: string,
    @Body() body: ConversationTagsDto,
  ): Promise<ConversationTagsResponse> {
    const workspaceId = principal.workspace?.id;
    if (workspaceId === undefined) throw new AppError('not_found');
    return this.tags.update(asWorkspaceId(workspaceId), conversationId, principal.userId, body);
  }
}
