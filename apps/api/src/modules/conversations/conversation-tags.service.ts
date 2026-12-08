// SPDX-License-Identifier: AGPL-3.0-only
import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';

import type {
  ConversationStatus,
  ConversationTagsRequest,
  ConversationTagsResponse,
} from '@app/shared';

import { AppError } from '../../common/errors';
import { isUuid, type UserId, type WorkspaceId } from '../../db/ids';
import { AuditService } from '../audit';
import { notifyWorkspace } from '../realtime';

function returnedRows<Row>(result: unknown): Row[] {
  if (!Array.isArray(result)) return [];
  return result.length === 2 && Array.isArray(result[0]) ? (result[0] as Row[]) : (result as Row[]);
}

@Injectable()
export class ConversationTagsService {
  constructor(
    private readonly ds: DataSource,
    private readonly audit: AuditService,
  ) {}

  async update(
    workspaceId: WorkspaceId,
    conversationId: string,
    actorUserId: UserId,
    body: ConversationTagsRequest,
  ): Promise<ConversationTagsResponse> {
    if (!isUuid(conversationId)) throw new AppError('not_found');
    return this.ds.transaction(async (manager) => {
      const result: unknown = await manager.query(
        `UPDATE conversations SET tags = $3::text[]
          WHERE workspace_id = $1 AND id = $2
          RETURNING id, bot_id, status, tags`,
        [workspaceId, conversationId, body.tags],
      );
      const row = returnedRows<{
        id: string;
        bot_id: string;
        status: ConversationStatus;
        tags: string[];
      }>(result)[0];
      if (row === undefined) throw new AppError('not_found');
      await this.audit.record(
        {
          workspaceId,
          actorUserId,
          action: 'conversation.tags_changed',
          targetType: 'conversation',
          targetId: conversationId,
          metadata: { tags: row.tags },
        },
        manager,
      );
      await notifyWorkspace(manager, workspaceId, {
        type: 'conversation.updated',
        conversationId,
        botId: row.bot_id,
        status: row.status,
      });
      return { tags: row.tags };
    });
  }
}
