// SPDX-License-Identifier: AGPL-3.0-only
import type { MigrationInterface, QueryRunner } from 'typeorm';

export class SlackWebhookDestinations1795170000000 implements MigrationInterface {
  name = 'SlackWebhookDestinations1795170000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "webhooks"
      ADD COLUMN "destination" text NOT NULL DEFAULT 'signed'
    `);
    await queryRunner.query(`
      ALTER TABLE "webhooks"
      ADD CONSTRAINT "webhooks_destination_check" CHECK ("destination" IN ('signed','slack'))
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "webhooks" DROP CONSTRAINT "webhooks_destination_check"`);
    await queryRunner.query(`ALTER TABLE "webhooks" DROP COLUMN "destination"`);
  }
}
