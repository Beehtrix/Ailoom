// SPDX-License-Identifier: AGPL-3.0-only
import { Injectable, Optional } from '@nestjs/common';

import type {
  ConversationCounts,
  ConversationDetail,
  ConversationInboxQuery,
  ConversationListItem,
  Page,
} from '@app/shared';

import { AppError } from '../../common/errors';
import type { UserId, WorkspaceId } from '../../db/ids';
import { AgentAssistService } from '../agent-assist';
import {
  toAdminMessage,
  toConversationDetail,
  toConversationListItem,
} from './conversations.mapper';
import { CustomerUploadsRepository } from './customer-uploads.repository';
import { InboxQuery } from './inbox.repository';
import { MessagesRepository } from './messages.repository';
import { VisitorBlocksService } from './visitor-blocks.service';

/** The agent inbox read paths (spec §17.7). All queries are workspace-scoped. */
@Injectable()
export class ConversationsService {
  constructor(
    private readonly inbox: InboxQuery,
    private readonly messages: MessagesRepository,
    private readonly assist: AgentAssistService,
    private readonly uploads: CustomerUploadsRepository,
    @Optional() private readonly visitorBlocks?: VisitorBlocksService,
  ) {}

  async list(
    workspaceId: WorkspaceId,
    filters: ConversationInboxQuery,
    viewerUserId: UserId,
  ): Promise<Page<ConversationListItem>> {
    const page = await this.inbox.search(workspaceId, filters, viewerUserId);
    return {
      data: page.data.map(toConversationListItem),
      nextCursor: page.nextCursor,
    };
  }

  async counts(workspaceId: WorkspaceId, viewerUserId: UserId): Promise<ConversationCounts> {
    return this.inbox.counts(workspaceId, viewerUserId);
  }

  async detail(workspaceId: WorkspaceId, conversationId: string): Promise<ConversationDetail> {
    const row = await this.inbox.detail(workspaceId, conversationId);
    if (row === null) throw new AppError('not_found');

    const messages = await this.messages.listForConversation(workspaceId, conversationId);
    const uploads = (await this.uploads.listForConversation(workspaceId, conversationId)).map(
      (upload) => ({
        id: upload.id,
        filename: upload.filename,
        mimeType: upload.mime_type,
        sizeBytes: Number.parseInt(upload.size_bytes, 10),
        createdAt: new Date(upload.created_at).toISOString(),
        downloadUrl: `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/conversations/${encodeURIComponent(conversationId)}/uploads/${encodeURIComponent(upload.id)}`,
        uploadedBy: upload.uploader_type,
      }),
    );
    const contactHistory = await this.inbox.contactHistory(
      workspaceId,
      row.contact_id,
      conversationId,
    );
    const crmLinks = (await this.inbox.contactCrmLinks(workspaceId, row.contact_id)).map(
      (link) => ({
        integrationId: link.integration_id,
        integrationName: link.integration_name,
        provider: link.provider,
        objectType: link.object_type,
        externalObjectId: link.external_object_id,
        url:
          link.provider === 'hubspot' &&
          link.external_account_id !== null &&
          link.object_type === 'contact'
            ? `https://app.hubspot.com/contacts/${encodeURIComponent(link.external_account_id)}/record/0-1/${encodeURIComponent(link.external_object_id)}`
            : null,
      }),
    );
    const aiMessageIds = messages
      .filter((message) => message.role === 'ai')
      .map((message) => message.id);
    const traceIds = await this.inbox.traceIdsByMessageIds(workspaceId, aiMessageIds);
    const authorIds = [
      ...new Set(
        messages.flatMap((message) =>
          message.authorUserId === null ? [] : [message.authorUserId],
        ),
      ),
    ];
    const authors = await this.inbox.authorsByIds(authorIds);

    return toConversationDetail(
      row,
      messages.map((message) =>
        toAdminMessage(
          message,
          traceIds.get(message.id) ?? null,
          message.authorUserId === null ? null : (authors.get(message.authorUserId) ?? null),
        ),
      ),
      contactHistory,
      crmLinks,
      await this.assist.summaryEnabled(workspaceId, row.bot_id),
      await this.assist.latest(workspaceId, conversationId),
      await this.assist.suggestedRepliesEnabled(workspaceId, row.bot_id),
      await this.assist.latestSuggestedReply(workspaceId, conversationId),
      uploads,
      await this.visitorBlocks?.statusForConversation(workspaceId, conversationId),
    );
  }
}
