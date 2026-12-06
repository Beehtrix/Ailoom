// SPDX-License-Identifier: AGPL-3.0-only
import type { MigrationInterface, QueryRunner } from 'typeorm';

export class PrivateEgressAgents1795160000000 implements MigrationInterface {
  name = 'PrivateEgressAgents1795160000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE private_egress_agents (
         id uuid PRIMARY KEY,
         workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
         name text NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
         token_hash char(64) NOT NULL UNIQUE,
         token_suffix char(8) NOT NULL,
         revoked_at timestamptz,
         last_seen_at timestamptz,
         created_at timestamptz NOT NULL DEFAULT now(),
         UNIQUE (id, workspace_id)
       )`,
    );
    await queryRunner.query(
      `CREATE TABLE private_egress_connections (
         id uuid PRIMARY KEY,
         workspace_id uuid NOT NULL,
         agent_id uuid NOT NULL,
         name text NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
         origin text NOT NULL CHECK (length(origin) BETWEEN 8 AND 2000),
         enabled boolean NOT NULL DEFAULT true,
         created_at timestamptz NOT NULL DEFAULT now(),
         updated_at timestamptz NOT NULL DEFAULT now(),
         UNIQUE (id, workspace_id),
         UNIQUE (workspace_id, agent_id, name),
         FOREIGN KEY (agent_id, workspace_id)
           REFERENCES private_egress_agents(id, workspace_id) ON DELETE CASCADE
       )`,
    );
    await queryRunner.query(
      `CREATE TABLE private_egress_requests (
         id uuid PRIMARY KEY,
         workspace_id uuid NOT NULL,
         agent_id uuid NOT NULL,
         connection_id uuid NOT NULL,
         action_id uuid NOT NULL,
         action_version integer NOT NULL CHECK (action_version > 0),
         is_write boolean NOT NULL,
         request_ciphertext bytea NOT NULL,
         request_iv bytea NOT NULL,
         request_tag bytea NOT NULL,
         request_key_version integer NOT NULL,
         status text NOT NULL CHECK (status IN ('pending', 'claimed', 'complete', 'failed', 'expired')),
         lease_expires_at timestamptz,
         expires_at timestamptz NOT NULL,
         response_ciphertext bytea,
         response_iv bytea,
         response_tag bytea,
         response_key_version integer,
         error_code text,
         created_at timestamptz NOT NULL DEFAULT now(),
         completed_at timestamptz,
         FOREIGN KEY (agent_id, workspace_id)
           REFERENCES private_egress_agents(id, workspace_id) ON DELETE CASCADE,
         FOREIGN KEY (connection_id, workspace_id)
           REFERENCES private_egress_connections(id, workspace_id) ON DELETE CASCADE
       )`,
    );
    await queryRunner.query(
      "CREATE INDEX private_egress_requests_claim_idx ON private_egress_requests (agent_id, created_at) WHERE status IN ('pending', 'claimed')",
    );
    await queryRunner.query(
      'CREATE INDEX private_egress_connections_workspace_idx ON private_egress_connections (workspace_id, enabled, created_at)',
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP INDEX private_egress_connections_workspace_idx');
    await queryRunner.query('DROP INDEX private_egress_requests_claim_idx');
    await queryRunner.query('DROP TABLE private_egress_requests');
    await queryRunner.query('DROP TABLE private_egress_connections');
    await queryRunner.query('DROP TABLE private_egress_agents');
  }
}
