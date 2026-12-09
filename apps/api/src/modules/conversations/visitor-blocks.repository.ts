// SPDX-License-Identifier: AGPL-3.0-only
import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import type { EntityManager } from 'typeorm';

interface ConversationBlockTarget {
  contact_id: string;
  visitor_ip_hash: string | null;
}

interface BlockStatusRow {
  visitor_blocked: boolean;
  ip_blocked: boolean;
  ip_available: boolean;
}

@Injectable()
export class VisitorBlocksRepository {
  constructor(private readonly ds: DataSource) {}

  async isBlocked(
    workspaceId: string,
    contactId: string | null,
    ipHashes: string[],
  ): Promise<boolean> {
    const rows = await this.ds.query<{ blocked: boolean }[]>(
      `SELECT EXISTS (
         SELECT 1 FROM visitor_blocks
          WHERE workspace_id = $1
            AND ((contact_id IS NOT NULL AND contact_id = $2::uuid)
              OR (ip_hash IS NOT NULL AND ip_hash = ANY($3::text[])))
       ) AS blocked`,
      [workspaceId, contactId, ipHashes],
    );
    return rows[0]?.blocked === true;
  }

  async conversationTarget(
    workspaceId: string,
    conversationId: string,
    manager: EntityManager = this.ds.manager,
  ): Promise<ConversationBlockTarget | null> {
    const rows = await manager.query<ConversationBlockTarget[]>(
      `SELECT contact_id, visitor_ip_hash
         FROM conversations
        WHERE workspace_id = $1 AND id = $2`,
      [workspaceId, conversationId],
    );
    return rows[0] ?? null;
  }

  async status(
    workspaceId: string,
    conversationId: string,
    manager: EntityManager = this.ds.manager,
  ): Promise<BlockStatusRow | null> {
    const rows = await manager.query<BlockStatusRow[]>(
      `SELECT
         EXISTS (
           SELECT 1 FROM visitor_blocks b
            WHERE b.workspace_id = c.workspace_id AND b.contact_id = c.contact_id
         ) AS visitor_blocked,
         EXISTS (
           SELECT 1 FROM visitor_blocks b
            WHERE b.workspace_id = c.workspace_id AND b.ip_hash = c.visitor_ip_hash
         ) AS ip_blocked,
         c.visitor_ip_hash IS NOT NULL AS ip_available
       FROM conversations c
       WHERE c.workspace_id = $1 AND c.id = $2`,
      [workspaceId, conversationId],
    );
    return rows[0] ?? null;
  }

  async blockVisitor(
    workspaceId: string,
    contactId: string,
    actorUserId: string,
    manager: EntityManager,
  ): Promise<void> {
    await manager.query(
      `INSERT INTO visitor_blocks (workspace_id, contact_id, source_contact_id, blocked_by_user_id)
       VALUES ($1, $2, $2, $3)
       ON CONFLICT (workspace_id, contact_id) WHERE contact_id IS NOT NULL DO NOTHING`,
      [workspaceId, contactId, actorUserId],
    );
  }

  async blockIp(
    workspaceId: string,
    ipHash: string,
    sourceContactId: string,
    actorUserId: string,
    manager: EntityManager,
  ): Promise<void> {
    await manager.query(
      `INSERT INTO visitor_blocks (workspace_id, ip_hash, source_contact_id, blocked_by_user_id)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (workspace_id, ip_hash) WHERE ip_hash IS NOT NULL DO NOTHING`,
      [workspaceId, ipHash, sourceContactId, actorUserId],
    );
  }

  async unblockVisitor(
    workspaceId: string,
    contactId: string,
    manager: EntityManager,
  ): Promise<void> {
    await manager.query('DELETE FROM visitor_blocks WHERE workspace_id = $1 AND contact_id = $2', [
      workspaceId,
      contactId,
    ]);
  }

  async unblockIp(workspaceId: string, ipHash: string, manager: EntityManager): Promise<void> {
    await manager.query('DELETE FROM visitor_blocks WHERE workspace_id = $1 AND ip_hash = $2', [
      workspaceId,
      ipHash,
    ]);
  }
}
