// SPDX-License-Identifier: AGPL-3.0-only
import type { MigrationInterface, QueryRunner } from 'typeorm';

export class StaffMfa1795130000000 implements MigrationInterface {
  name = 'StaffMfa1795130000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE users
         ADD COLUMN totp_secret_ciphertext bytea,
         ADD COLUMN totp_secret_iv bytea,
         ADD COLUMN totp_secret_tag bytea,
         ADD COLUMN totp_key_version integer,
         ADD COLUMN totp_pending_at timestamptz,
         ADD COLUMN totp_enabled_at timestamptz,
         ADD COLUMN totp_last_step bigint,
         ADD CONSTRAINT users_totp_secret_complete CHECK (
           (totp_secret_ciphertext IS NULL AND totp_secret_iv IS NULL AND totp_secret_tag IS NULL AND totp_key_version IS NULL)
           OR
           (totp_secret_ciphertext IS NOT NULL AND totp_secret_iv IS NOT NULL AND totp_secret_tag IS NOT NULL AND totp_key_version IS NOT NULL)
         )`,
    );
    await queryRunner.query(
      `CREATE TABLE auth_mfa_recovery_codes (
         user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
         code_hash text NOT NULL,
         created_at timestamptz NOT NULL DEFAULT now(),
         PRIMARY KEY (user_id, code_hash)
       )`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE auth_mfa_recovery_codes');
    await queryRunner.query(
      `ALTER TABLE users
         DROP CONSTRAINT users_totp_secret_complete,
         DROP COLUMN totp_enabled_at,
         DROP COLUMN totp_last_step,
         DROP COLUMN totp_pending_at,
         DROP COLUMN totp_key_version,
         DROP COLUMN totp_secret_tag,
         DROP COLUMN totp_secret_iv,
         DROP COLUMN totp_secret_ciphertext`,
    );
  }
}
