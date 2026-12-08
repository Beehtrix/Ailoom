// SPDX-License-Identifier: AGPL-3.0-only
import { Inject, Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';

import { AppError } from '../../common/errors';
import { AUDIT_LOG, type AuditWriter } from '../../common/ports/audit';
import { FILE_STORAGE, type FileStorage } from '../../common/storage';
import { isUuid, type WorkspaceId } from '../../db/ids';

interface IdRow {
  id: string;
}

interface UploadRow {
  id: string;
  storage_key: string;
}

/** Erases one visitor and every local record or file that can identify their conversations. */
@Injectable()
export class ContactDataErasureService {
  constructor(
    private readonly ds: DataSource,
    @Inject(FILE_STORAGE) private readonly storage: FileStorage,
    @Inject(AUDIT_LOG) private readonly audit: AuditWriter,
  ) {}

  async erase(workspaceId: WorkspaceId, actorUserId: string, contactId: string): Promise<void> {
    if (!isUuid(contactId)) throw new AppError('not_found');

    await this.ds.transaction(async (manager) => {
      // The lock makes uploads' contact foreign-key checks wait until erasure commits. The upload
      // endpoint removes its staged blob if that later insert finds the contact has been erased.
      const contact = await manager.query<IdRow[]>(
        'SELECT id FROM contacts WHERE workspace_id = $1 AND id = $2 FOR UPDATE',
        [workspaceId, contactId],
      );
      if (contact.length === 0) throw new AppError('not_found');

      const conversations = await manager.query<IdRow[]>(
        'SELECT id FROM conversations WHERE workspace_id = $1 AND contact_id = $2',
        [workspaceId, contactId],
      );
      const conversationIds = conversations.map(({ id }) => id);
      const messages =
        conversationIds.length === 0
          ? []
          : await manager.query<IdRow[]>(
              'SELECT id FROM messages WHERE workspace_id = $1 AND conversation_id = ANY($2::uuid[])',
              [workspaceId, conversationIds],
            );
      const messageIds = messages.map(({ id }) => id);

      const uploads = await manager.query<UploadRow[]>(
        `SELECT f.id, f.storage_key
           FROM customer_uploads cu
           JOIN files f ON f.id = cu.file_id AND f.workspace_id = cu.workspace_id
          WHERE cu.workspace_id = $1 AND cu.contact_id = $2
          ORDER BY f.id`,
        [workspaceId, contactId],
      );
      // Blob keys exist only in `files`; delete every object before removing those rows. Storage
      // deletion is idempotent, so a retry after a partial storage failure is safe.
      for (const upload of uploads) await this.storage.delete(upload.storage_key);

      if (conversationIds.length > 0) {
        await manager.query(
          `DELETE FROM notifications
            WHERE workspace_id = $1 AND payload->>'conversationId' = ANY($2::text[])`,
          [workspaceId, conversationIds],
        );
        // These foreign keys use SET NULL to preserve operational metrics during normal cleanup;
        // an explicit erasure must remove their conversation-specific content as well.
        await manager.query(
          `DELETE FROM tool_invocations
            WHERE workspace_id = $1 AND conversation_id = ANY($2::uuid[])`,
          [workspaceId, conversationIds],
        );
        await manager.query(
          `DELETE FROM generation_traces
            WHERE workspace_id = $1
              AND (conversation_id = ANY($2::uuid[])
                OR message_id = ANY($3::uuid[])
                OR trigger_message_id = ANY($3::uuid[]))`,
          [workspaceId, conversationIds, messageIds],
        );
      } else if (messageIds.length > 0) {
        await manager.query(
          `DELETE FROM generation_traces
            WHERE workspace_id = $1
              AND (message_id = ANY($2::uuid[]) OR trigger_message_id = ANY($2::uuid[]))`,
          [workspaceId, messageIds],
        );
      }

      // Outbox payloads can contain contact fields and message text. Clear pending as well as
      // delivered records; webhook delivery rows do not have a foreign key to the outbox.
      const eventIds = await manager.query<IdRow[]>(
        `SELECT id FROM integration_events
          WHERE workspace_id = $1
            AND (aggregate_id = ANY($2::uuid[])
              OR data->>'contactId' = $3
              OR data->>'conversationId' = ANY($4::text[]))`,
        [workspaceId, [contactId, ...conversationIds, ...messageIds], contactId, conversationIds],
      );
      const integrationEventIds = eventIds.map(({ id }) => id);
      if (integrationEventIds.length > 0) {
        await manager.query(
          'DELETE FROM webhook_deliveries WHERE workspace_id = $1 AND event_id = ANY($2::uuid[])',
          [workspaceId, integrationEventIds],
        );
        // integration_deliveries reference the event with ON DELETE CASCADE.
        await manager.query('DELETE FROM integration_events WHERE id = ANY($1::uuid[])', [
          integrationEventIds,
        ]);
      }

      if (uploads.length > 0) {
        await manager.query('DELETE FROM files WHERE id = ANY($1::uuid[])', [
          uploads.map(({ id }) => id),
        ]);
      }

      // FK cascades remove conversations, messages, CRM links, identity assertions, action and
      // procedure runs, notes, artifacts, and customer-upload rows for this contact.
      await manager.query('DELETE FROM contacts WHERE workspace_id = $1 AND id = $2', [
        workspaceId,
        contactId,
      ]);
      await this.audit.record(
        {
          workspaceId,
          actorUserId,
          action: 'contact.data_erased',
          targetType: 'contact',
          targetId: contactId,
          metadata: {
            conversations: conversationIds.length,
            uploads: uploads.length,
          },
        },
        manager,
      );
    });
  }
}
