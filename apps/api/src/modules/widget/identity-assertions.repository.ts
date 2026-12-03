// SPDX-License-Identifier: AGPL-3.0-only
import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';

import type { WorkspaceId } from '../../db/ids';

/** Persists only assertion ids and expiry; JWTs and customer claims are never stored. */
@Injectable()
export class IdentityAssertionsRepository {
  constructor(private readonly ds: DataSource) {}

  async consume(
    workspaceId: WorkspaceId,
    botId: string,
    assertionId: string,
    expiresAt: Date,
    now: Date,
  ): Promise<boolean> {
    return this.ds.transaction(async (manager) => {
      await manager.query(`DELETE FROM visitor_identity_assertions WHERE expires_at <= $1`, [now]);
      const rows = await manager.query<{ id: string }[]>(
        `INSERT INTO visitor_identity_assertions
           (workspace_id, bot_id, assertion_id, expires_at)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (workspace_id, bot_id, assertion_id) DO NOTHING
         RETURNING id`,
        [workspaceId, botId, assertionId, expiresAt],
      );
      return rows.length === 1;
    });
  }
}
