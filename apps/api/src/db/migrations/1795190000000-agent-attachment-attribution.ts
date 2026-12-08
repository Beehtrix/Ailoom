// SPDX-License-Identifier: AGPL-3.0-only
import type { MigrationInterface, QueryRunner } from 'typeorm';

export class AgentAttachmentAttribution1795190000000 implements MigrationInterface {
  name = 'AgentAttachmentAttribution1795190000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      'ALTER TABLE bots ADD COLUMN allow_attachments boolean NOT NULL DEFAULT false',
    );
    await queryRunner.query(`
      ALTER TABLE customer_uploads
        ADD COLUMN uploader_type text NOT NULL DEFAULT 'visitor',
        ADD COLUMN uploaded_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
        ADD CONSTRAINT customer_uploads_uploader_type_check
          CHECK (uploader_type IN ('visitor', 'agent')),
        ADD CONSTRAINT customer_uploads_agent_attribution_check
          CHECK (uploader_type = 'agent' OR uploaded_by_user_id IS NULL)
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE customer_uploads
        DROP CONSTRAINT customer_uploads_agent_attribution_check,
        DROP CONSTRAINT customer_uploads_uploader_type_check,
        DROP COLUMN uploaded_by_user_id,
        DROP COLUMN uploader_type
    `);
    await queryRunner.query('ALTER TABLE bots DROP COLUMN allow_attachments');
  }
}
