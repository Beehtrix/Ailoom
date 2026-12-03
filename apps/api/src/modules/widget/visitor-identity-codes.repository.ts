// SPDX-License-Identifier: AGPL-3.0-only
import { Injectable } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { DataSource } from 'typeorm';

import type { ContactId, WorkspaceId } from '../../db/ids';

/** Stores only keyed hashes and expiry metadata for email ownership challenges. */
@Injectable()
export class VisitorIdentityCodesRepository {
  constructor(private readonly ds: DataSource) {}

  async issue(
    manager: EntityManager,
    input: {
      workspaceId: WorkspaceId;
      botId: string;
      contactId: ContactId;
      emailHash: Buffer;
      codeHash: Buffer;
      expiresAt: Date;
      now: Date;
    },
  ): Promise<boolean> {
    await manager.query(
      `DELETE FROM visitor_identity_codes
        WHERE created_at <= $1`,
      [new Date(input.now.getTime() - 24 * 60 * 60 * 1000)],
    );
    await manager.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [
      `visitor-identity:${input.workspaceId}:${input.contactId}`,
    ]);
    const rows = await manager.query<{ count: number }[]>(
      `SELECT count(*)::int AS count
         FROM visitor_identity_codes
        WHERE workspace_id = $1 AND contact_id = $2 AND created_at > $3`,
      [input.workspaceId, input.contactId, new Date(input.now.getTime() - 60 * 60 * 1000)],
    );
    if ((rows[0]?.count ?? 0) >= 3) return false;

    await manager.query(
      `UPDATE visitor_identity_codes
          SET consumed_at = $3
        WHERE workspace_id = $1 AND contact_id = $2 AND consumed_at IS NULL`,
      [input.workspaceId, input.contactId, input.now],
    );
    await manager.query(
      `INSERT INTO visitor_identity_codes
         (workspace_id, bot_id, contact_id, email_hash, code_hash, expires_at, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [
        input.workspaceId,
        input.botId,
        input.contactId,
        input.emailHash,
        input.codeHash,
        input.expiresAt,
        input.now,
      ],
    );
    return true;
  }

  async consume(
    workspaceId: WorkspaceId,
    botId: string,
    contactId: ContactId,
    emailHash: Buffer,
    codeHash: Buffer,
    now: Date,
  ): Promise<boolean> {
    return this.ds.transaction(async (manager) => {
      const result: unknown = await manager.query(
        `WITH candidate AS (
           SELECT id
             FROM visitor_identity_codes
            WHERE workspace_id = $1 AND bot_id = $2 AND contact_id = $3
              AND email_hash = $4 AND expires_at > $5
              AND consumed_at IS NULL AND attempt_count < 5
            ORDER BY created_at DESC
            LIMIT 1
            FOR UPDATE
         )
         UPDATE visitor_identity_codes AS code
            SET attempt_count = code.attempt_count + 1,
                consumed_at = CASE
                  WHEN code.code_hash = $6 OR code.attempt_count + 1 >= 5 THEN $5
                  ELSE NULL
                END
           FROM candidate
          WHERE code.id = candidate.id
         RETURNING code.code_hash = $6 AS valid`,
        [workspaceId, botId, contactId, emailHash, now, codeHash],
      );
      // PostgreSQL returns UPDATE ... RETURNING as [rows, rowCount] through TypeORM.
      const tuple = result as unknown[];
      const rows = (Array.isArray(tuple) ? tuple[0] : []) as { valid: boolean }[];
      return rows[0]?.valid === true;
    });
  }
}
