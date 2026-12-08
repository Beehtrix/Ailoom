// SPDX-License-Identifier: AGPL-3.0-only
import type { MigrationInterface, QueryRunner } from 'typeorm';

export class ConversationTags1795180000000 implements MigrationInterface {
  name = 'ConversationTags1795180000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE conversations ADD COLUMN tags text[] NOT NULL DEFAULT '{}'`,
    );
    await queryRunner.query(
      `ALTER TABLE conversations ADD CONSTRAINT conversations_tags_limit_check CHECK (cardinality(tags) <= 20)`,
    );
    await queryRunner.query(
      `CREATE INDEX conversations_tags_idx ON conversations USING gin (tags)`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX conversations_tags_idx`);
    await queryRunner.query(
      `ALTER TABLE conversations DROP CONSTRAINT conversations_tags_limit_check`,
    );
    await queryRunner.query(`ALTER TABLE conversations DROP COLUMN tags`);
  }
}
