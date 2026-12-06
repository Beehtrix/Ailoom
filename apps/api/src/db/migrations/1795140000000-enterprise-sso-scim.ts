// SPDX-License-Identifier: AGPL-3.0-only
import type { MigrationInterface, QueryRunner } from 'typeorm';

export class EnterpriseSsoScim1795140000000 implements MigrationInterface {
  name = 'EnterpriseSsoScim1795140000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE workspace_sso_config (
        workspace_id uuid PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
        provider text NOT NULL CHECK (provider IN ('oidc', 'saml')),
        enabled boolean NOT NULL DEFAULT false,
        config_ciphertext bytea NOT NULL,
        config_iv bytea NOT NULL,
        config_tag bytea NOT NULL,
        config_key_version integer NOT NULL,
        role_mapping jsonb NOT NULL DEFAULT '{}'::jsonb,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        CHECK (octet_length(config_iv) = 12),
        CHECK (octet_length(config_tag) = 16)
      )
    `);
    await queryRunner.query(`
      CREATE TABLE workspace_scim_credentials (
        workspace_id uuid PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
        token_hash char(64) NOT NULL,
        token_suffix char(8) NOT NULL,
        rotated_at timestamptz NOT NULL DEFAULT now()
      )
    `);
    await queryRunner.query(`
      CREATE TABLE sso_auth_states (
        state_hash char(64) PRIMARY KEY,
        workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
        provider text NOT NULL CHECK (provider IN ('oidc', 'saml')),
        state_ciphertext bytea NOT NULL,
        state_iv bytea NOT NULL CHECK (octet_length(state_iv) = 12),
        state_tag bytea NOT NULL CHECK (octet_length(state_tag) = 16),
        state_key_version integer NOT NULL,
        expires_at timestamptz NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now()
      )
    `);
    await queryRunner.query(
      'CREATE INDEX sso_auth_states_expires_idx ON sso_auth_states (expires_at)',
    );
    await queryRunner.query(`
      CREATE TABLE sso_saml_cache (
        cache_key text PRIMARY KEY,
        cache_value text NOT NULL,
        expires_at timestamptz NOT NULL
      )
    `);
    await queryRunner.query(
      'CREATE INDEX sso_saml_cache_expires_idx ON sso_saml_cache (expires_at)',
    );
    await queryRunner.query(`
      CREATE TABLE sso_identities (
        workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
        issuer text NOT NULL,
        subject text NOT NULL,
        user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        created_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (workspace_id, issuer, subject),
        UNIQUE (workspace_id, user_id, issuer)
      )
    `);
    await queryRunner.query('CREATE INDEX sso_identities_user_idx ON sso_identities (user_id)');
    await queryRunner.query(`
      CREATE TABLE sso_blocked_identities (
        workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
        issuer text NOT NULL,
        subject text NOT NULL,
        user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        blocked_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (workspace_id, issuer, subject)
      )
    `);
    await queryRunner.query(`
      CREATE TABLE scim_identities (
        workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
        external_id text NOT NULL CHECK (length(external_id) BETWEEN 1 AND 255),
        user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        role text NOT NULL DEFAULT 'agent' CHECK (role IN ('agent', 'admin')),
        created_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (workspace_id, external_id),
        UNIQUE (workspace_id, user_id)
      )
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE scim_identities');
    await queryRunner.query('DROP TABLE sso_blocked_identities');
    await queryRunner.query('DROP TABLE sso_identities');
    await queryRunner.query('DROP INDEX sso_saml_cache_expires_idx');
    await queryRunner.query('DROP TABLE sso_saml_cache');
    await queryRunner.query('DROP INDEX sso_auth_states_expires_idx');
    await queryRunner.query('DROP TABLE sso_auth_states');
    await queryRunner.query('DROP TABLE workspace_scim_credentials');
    await queryRunner.query('DROP TABLE workspace_sso_config');
  }
}
