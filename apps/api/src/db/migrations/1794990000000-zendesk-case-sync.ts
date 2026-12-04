// SPDX-License-Identifier: AGPL-3.0-only
import type { MigrationInterface, QueryRunner } from 'typeorm';

export class ZendeskCaseSync1794990000000 implements MigrationInterface {
  name = 'ZendeskCaseSync1794990000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "integrations" ADD "case_sync_enabled" boolean NOT NULL DEFAULT false`,
    );
    await queryRunner.query(
      `ALTER TABLE "integrations" ADD CONSTRAINT "integrations_case_sync_provider_check" CHECK (NOT "case_sync_enabled" OR "provider" = 'zendesk')`,
    );
    await queryRunner.query(`ALTER TABLE "integration_deliveries" ADD "external_status" text`);
    await queryRunner.query(
      `ALTER TABLE "integration_deliveries" ADD "external_status_updated_at" TIMESTAMP WITH TIME ZONE`,
    );
    await queryRunner.query(
      `ALTER TABLE "integration_deliveries" ADD CONSTRAINT "integration_deliveries_external_status_check" CHECK ("external_status" IS NULL OR "external_status" IN ('new','open','pending','hold','solved','closed'))`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "integration_deliveries" DROP CONSTRAINT "integration_deliveries_external_status_check"`,
    );
    await queryRunner.query(
      `ALTER TABLE "integration_deliveries" DROP COLUMN "external_status_updated_at"`,
    );
    await queryRunner.query(`ALTER TABLE "integration_deliveries" DROP COLUMN "external_status"`);
    await queryRunner.query(
      `ALTER TABLE "integrations" DROP CONSTRAINT "integrations_case_sync_provider_check"`,
    );
    await queryRunner.query(`ALTER TABLE "integrations" DROP COLUMN "case_sync_enabled"`);
  }
}
