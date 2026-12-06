// SPDX-License-Identifier: AGPL-3.0-only
import { Injectable } from '@nestjs/common';
import { DataSource, Not } from 'typeorm';
import type { EntityManager } from 'typeorm';

import { AppError } from '../../common/errors';
import type { WorkspaceId } from '../../db/ids';
import { TenantRepository } from '../../db/tenant.repository';
import { ConversationEntity } from './entities/conversation.entity';

/** Conversations of one workspace. Every write is workspace-scoped. */
@Injectable()
export class ConversationsRepository extends TenantRepository<ConversationEntity> {
  constructor(private readonly ds: DataSource) {
    super(ds.getRepository(ConversationEntity));
  }

  /**
   * The conversation a returning visitor resumes (spec §17.9): the most recent one that is not
   * closed, scoped to this contact and bot. `contactId` comes from the visitor token, never
   * from the request body.
   */
  async latestOpenForContact(
    workspaceId: WorkspaceId,
    botId: string,
    contactId: string,
  ): Promise<ConversationEntity | null> {
    return this.ds.getRepository(ConversationEntity).findOne({
      where: { workspaceId, botId, contactId, status: Not('closed') },
      order: { lastMessageAt: 'DESC', createdAt: 'DESC' },
    });
  }

  /**
   * Locks the conversation for the rest of the turn (spec §14.3): two requests for the same
   * conversation serialize here, so the second sees the first's streaming placeholder. Raw SQL
   * because TypeORM has no `SELECT … FOR UPDATE` through the repository API.
   */
  async lockForUpdate(
    workspaceId: WorkspaceId,
    id: string,
    manager: EntityManager,
  ): Promise<ConversationEntity> {
    const rows: unknown = await manager.query(
      `SELECT id FROM conversations WHERE id = $1 AND workspace_id = $2 FOR UPDATE`,
      [id, workspaceId],
    );
    if ((rows as unknown[]).length === 0) throw new AppError('not_found');

    const row = await manager
      .getRepository(ConversationEntity)
      .findOne({ where: { id, workspaceId } });
    if (row === null) throw new AppError('not_found');
    return row;
  }

  /** Hard-deletes old closed and AI-owned conversations, preserving any human handoff. */
  async deleteOlderThan(cutoff: Date): Promise<number> {
    // Bound each delete so retention does not hold a large cascade open on busy instances.
    // Human-owned and waiting-for-human conversations are never removed automatically.
    const batchSize = 1_000;
    let total = 0;
    for (;;) {
      const deleted = await this.ds.query<{ id: string }[]>(
        `DELETE FROM conversations
         WHERE id IN (
           SELECT id
           FROM conversations
           WHERE last_message_at < $1
             AND status IN ('closed', 'ai')
           ORDER BY last_message_at ASC
           LIMIT $2
         )
         RETURNING id`,
        [cutoff, batchSize],
      );
      total += deleted.length;
      if (deleted.length < batchSize) return total;
    }
  }

  async expiredConversationUploadBatch(
    cutoff: Date,
    limit = 200,
  ): Promise<{ fileId: string; storageKey: string }[]> {
    const rows = await this.ds.query<{ file_id: string; storage_key: string }[]>(
      `SELECT f.id AS file_id, f.storage_key
         FROM customer_uploads cu
         JOIN conversations c ON c.id = cu.conversation_id AND c.workspace_id = cu.workspace_id
         JOIN files f ON f.id = cu.file_id AND f.workspace_id = cu.workspace_id
        WHERE c.last_message_at < $1 AND c.status IN ('closed', 'ai')
        ORDER BY c.last_message_at, f.id LIMIT $2`,
      [cutoff, limit],
    );
    return rows.map((row) => ({ fileId: row.file_id, storageKey: row.storage_key }));
  }

  async deleteFileRows(fileIds: string[]): Promise<void> {
    if (fileIds.length === 0) return;
    await this.ds.query('DELETE FROM files WHERE id = ANY($1::uuid[])', [fileIds]);
  }
}
