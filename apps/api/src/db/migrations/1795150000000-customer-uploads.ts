// SPDX-License-Identifier: AGPL-3.0-only
import type { MigrationInterface, QueryRunner } from 'typeorm';

export class CustomerUploads1795150000000 implements MigrationInterface {
  name = 'CustomerUploads1795150000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE customer_uploads (
        file_id uuid PRIMARY KEY REFERENCES files(id) ON DELETE CASCADE,
        workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
        bot_id uuid NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
        contact_id uuid NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
        conversation_id uuid NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
        sensitive_consent boolean NOT NULL,
        scanned_at timestamptz NOT NULL,
        expires_at timestamptz NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now()
      )
    `);
    await queryRunner.query(
      'CREATE INDEX customer_uploads_retention_idx ON customer_uploads (expires_at, file_id)',
    );
    await queryRunner.query(
      'CREATE INDEX customer_uploads_conversation_idx ON customer_uploads (workspace_id, conversation_id, created_at)',
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP INDEX customer_uploads_conversation_idx');
    await queryRunner.query('DROP INDEX customer_uploads_retention_idx');
    await queryRunner.query('DROP TABLE customer_uploads');
  }
}
