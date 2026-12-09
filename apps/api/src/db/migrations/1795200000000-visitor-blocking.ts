// SPDX-License-Identifier: AGPL-3.0-only
import type { MigrationInterface, QueryRunner } from 'typeorm';

export class VisitorBlocking1795200000000 implements MigrationInterface {
  name = 'VisitorBlocking1795200000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('ALTER TABLE conversations ADD COLUMN visitor_ip_hash text');
    await queryRunner.query(`
      CREATE TABLE visitor_blocks (
        id uuid PRIMARY KEY DEFAULT uuidv7(),
        workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
        contact_id uuid,
        ip_hash text,
        source_contact_id uuid,
        blocked_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT visitor_blocks_one_target_check CHECK (
          (contact_id IS NOT NULL AND ip_hash IS NULL)
          OR (contact_id IS NULL AND ip_hash IS NOT NULL)
        ),
        CONSTRAINT visitor_blocks_ip_hash_check CHECK (
          ip_hash IS NULL OR ip_hash ~ '^v[0-9]+:[0-9a-f]{64}$'
        ),
        CONSTRAINT visitor_blocks_contact_fkey FOREIGN KEY (contact_id, workspace_id)
          REFERENCES contacts(id, workspace_id) ON DELETE CASCADE,
        CONSTRAINT visitor_blocks_source_contact_fkey FOREIGN KEY (source_contact_id, workspace_id)
          REFERENCES contacts(id, workspace_id) ON DELETE CASCADE
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX visitor_blocks_contact_unique
        ON visitor_blocks(workspace_id, contact_id) WHERE contact_id IS NOT NULL
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX visitor_blocks_ip_unique
        ON visitor_blocks(workspace_id, ip_hash) WHERE ip_hash IS NOT NULL
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE visitor_blocks');
    await queryRunner.query('ALTER TABLE conversations DROP COLUMN visitor_ip_hash');
  }
}
