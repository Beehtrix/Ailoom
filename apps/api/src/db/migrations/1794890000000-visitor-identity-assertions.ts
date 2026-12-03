// SPDX-License-Identifier: AGPL-3.0-only
import type { MigrationInterface, QueryRunner } from 'typeorm';

export class VisitorIdentityAssertions1794890000000 implements MigrationInterface {
  name = 'VisitorIdentityAssertions1794890000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "bots"
         ADD "identity_issuer" text,
         ADD "identity_public_jwk" jsonb`,
    );
    await queryRunner.query(
      `ALTER TABLE "contacts"
         ADD "identity_verified_at" TIMESTAMPTZ,
         ADD "identity_verification_method" text,
         ADD "identity_verified_email" text,
         ADD "identity_assertion_expires_at" TIMESTAMPTZ`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "contacts_id_workspace_id_key" ON "contacts" ("id", "workspace_id")`,
    );
    await queryRunner.query(
      `CREATE TABLE "visitor_identity_assertions" (
         "id" uuid NOT NULL DEFAULT uuidv7(),
         "workspace_id" uuid NOT NULL,
         "bot_id" uuid NOT NULL,
         "assertion_id" text NOT NULL,
         "expires_at" TIMESTAMPTZ NOT NULL,
         "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
         CONSTRAINT "visitor_identity_assertions_pkey" PRIMARY KEY ("id"),
         CONSTRAINT "visitor_identity_assertions_workspace_bot_fkey"
           FOREIGN KEY ("bot_id", "workspace_id") REFERENCES "bots" ("id", "workspace_id") ON DELETE CASCADE,
         CONSTRAINT "visitor_identity_assertions_unique"
           UNIQUE ("workspace_id", "bot_id", "assertion_id")
       )`,
    );
    await queryRunner.query(
      `CREATE INDEX "visitor_identity_assertions_expiry_idx" ON "visitor_identity_assertions" ("expires_at")`,
    );
    await queryRunner.query(
      `CREATE TABLE "visitor_identity_codes" (
         "id" uuid NOT NULL DEFAULT uuidv7(),
         "workspace_id" uuid NOT NULL,
         "bot_id" uuid NOT NULL,
         "contact_id" uuid NOT NULL,
         "email_hash" bytea NOT NULL,
         "code_hash" bytea NOT NULL,
         "expires_at" TIMESTAMPTZ NOT NULL,
         "attempt_count" smallint NOT NULL DEFAULT 0,
         "consumed_at" TIMESTAMPTZ,
         "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
         CONSTRAINT "visitor_identity_codes_pkey" PRIMARY KEY ("id"),
         CONSTRAINT "visitor_identity_codes_workspace_bot_fkey"
           FOREIGN KEY ("bot_id", "workspace_id") REFERENCES "bots" ("id", "workspace_id") ON DELETE CASCADE,
         CONSTRAINT "visitor_identity_codes_workspace_contact_fkey"
           FOREIGN KEY ("contact_id", "workspace_id") REFERENCES "contacts" ("id", "workspace_id") ON DELETE CASCADE,
         CONSTRAINT "visitor_identity_codes_attempt_count_check" CHECK ("attempt_count" BETWEEN 0 AND 5)
       )`,
    );
    await queryRunner.query(
      `CREATE INDEX "visitor_identity_codes_contact_created_idx" ON "visitor_identity_codes" ("workspace_id", "contact_id", "created_at")`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE "visitor_identity_codes"`);
    await queryRunner.query(`DROP TABLE "visitor_identity_assertions"`);
    await queryRunner.query(`DROP INDEX "contacts_id_workspace_id_key"`);
    await queryRunner.query(
      `ALTER TABLE "contacts"
         DROP COLUMN "identity_assertion_expires_at",
         DROP COLUMN "identity_verified_email",
         DROP COLUMN "identity_verification_method",
         DROP COLUMN "identity_verified_at"`,
    );
    await queryRunner.query(
      `ALTER TABLE "bots" DROP COLUMN "identity_public_jwk", DROP COLUMN "identity_issuer"`,
    );
  }
}
