// SPDX-License-Identifier: AGPL-3.0-only
import type { MigrationInterface, QueryRunner } from 'typeorm';

export class ControlledActions1794976400000 implements MigrationInterface {
  name = 'ControlledActions1794976400000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      'CREATE UNIQUE INDEX conversations_id_workspace_id_key ON conversations (id, workspace_id)',
    );
    await queryRunner.query(
      'CREATE TABLE workspace_action_controls (\n' +
        '  workspace_id uuid PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,\n' +
        '  enabled boolean NOT NULL DEFAULT false,\n' +
        '  updated_at timestamptz NOT NULL DEFAULT now()\n' +
        ')',
    );
    await queryRunner.query(
      'CREATE TABLE bot_actions (\n' +
        '  id uuid NOT NULL DEFAULT uuidv7(),\n' +
        '  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,\n' +
        '  bot_id uuid NOT NULL,\n' +
        '  name text NOT NULL,\n' +
        '  definition jsonb NOT NULL,\n' +
        '  version integer NOT NULL CHECK (version > 0),\n' +
        '  enabled boolean NOT NULL DEFAULT false,\n' +
        '  tested_definition_hash text,\n' +
        '  tested_at timestamptz,\n' +
        '  archived_at timestamptz,\n' +
        '  created_at timestamptz NOT NULL DEFAULT now(),\n' +
        '  updated_at timestamptz NOT NULL DEFAULT now(),\n' +
        '  PRIMARY KEY (id),\n' +
        '  UNIQUE (workspace_id, bot_id, name),\n' +
        '  UNIQUE (id, workspace_id, bot_id),\n' +
        '  FOREIGN KEY (bot_id, workspace_id) REFERENCES bots(id, workspace_id) ON DELETE CASCADE\n' +
        ')',
    );
    await queryRunner.query(
      'CREATE TABLE bot_action_versions (\n' +
        '  id uuid NOT NULL DEFAULT uuidv7(),\n' +
        '  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,\n' +
        '  bot_id uuid NOT NULL,\n' +
        '  action_id uuid NOT NULL,\n' +
        '  version integer NOT NULL CHECK (version > 0),\n' +
        '  definition jsonb NOT NULL,\n' +
        '  created_at timestamptz NOT NULL DEFAULT now(),\n' +
        '  PRIMARY KEY (id),\n' +
        '  UNIQUE (workspace_id, action_id, version),\n' +
        '  UNIQUE (workspace_id, action_id, version, bot_id),\n' +
        '  FOREIGN KEY (bot_id, workspace_id) REFERENCES bots(id, workspace_id) ON DELETE CASCADE,\n' +
        '  FOREIGN KEY (action_id, workspace_id, bot_id) REFERENCES bot_actions(id, workspace_id, bot_id) ON DELETE CASCADE\n' +
        ')',
    );
    await queryRunner.query(
      'CREATE TABLE bot_action_auth_secrets (\n' +
        '  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,\n' +
        '  action_id uuid NOT NULL,\n' +
        '  version integer NOT NULL,\n' +
        '  header_name text NOT NULL,\n' +
        '  ciphertext bytea NOT NULL,\n' +
        '  iv bytea NOT NULL,\n' +
        '  tag bytea NOT NULL,\n' +
        '  key_version integer NOT NULL,\n' +
        '  PRIMARY KEY (workspace_id, action_id, version),\n' +
        '  FOREIGN KEY (workspace_id, action_id, version) REFERENCES bot_action_versions(workspace_id, action_id, version) ON DELETE CASCADE\n' +
        ')',
    );
    await queryRunner.query(
      'CREATE TABLE bot_action_runs (\n' +
        '  id uuid NOT NULL DEFAULT uuidv7(),\n' +
        '  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,\n' +
        '  bot_id uuid NOT NULL,\n' +
        '  action_id uuid NOT NULL,\n' +
        '  action_version integer NOT NULL,\n' +
        '  conversation_id uuid,\n' +
        '  contact_id uuid NOT NULL,\n' +
        '  idempotency_key text NOT NULL,\n' +
        '  request_hash text NOT NULL,\n' +
        '  payload_ciphertext bytea NOT NULL,\n' +
        '  payload_iv bytea NOT NULL,\n' +
        '  payload_tag bytea NOT NULL,\n' +
        '  payload_key_version integer NOT NULL,\n' +
        "  status text NOT NULL CHECK (status IN ('pending_confirmation', 'pending_approval', 'ready', 'running', 'verified', 'unknown', 'failed', 'rejected', 'cancelled')),\n" +
        '  confirmation_expires_at timestamptz,\n' +
        '  confirmed_at timestamptz,\n' +
        '  approval_expires_at timestamptz,\n' +
        '  approved_at timestamptz,\n' +
        '  approved_by uuid,\n' +
        '  started_at timestamptz,\n' +
        '  finished_at timestamptz,\n' +
        '  created_at timestamptz NOT NULL DEFAULT now(),\n' +
        '  updated_at timestamptz NOT NULL DEFAULT now(),\n' +
        '  PRIMARY KEY (id),\n' +
        '  UNIQUE (workspace_id, action_id, idempotency_key),\n' +
        '  UNIQUE (id, workspace_id),\n' +
        '  UNIQUE (id, workspace_id, action_id, action_version),\n' +
        '  FOREIGN KEY (bot_id, workspace_id) REFERENCES bots(id, workspace_id) ON DELETE CASCADE,\n' +
        '  FOREIGN KEY (action_id, workspace_id, bot_id) REFERENCES bot_actions(id, workspace_id, bot_id) ON DELETE CASCADE,\n' +
        '  FOREIGN KEY (workspace_id, action_id, action_version, bot_id) REFERENCES bot_action_versions(workspace_id, action_id, version, bot_id) ON DELETE CASCADE,\n' +
        '  FOREIGN KEY (contact_id, workspace_id) REFERENCES contacts(id, workspace_id) ON DELETE CASCADE,\n' +
        '  FOREIGN KEY (conversation_id, workspace_id) REFERENCES conversations(id, workspace_id) ON DELETE CASCADE\n' +
        ')',
    );
    await queryRunner.query(
      'CREATE INDEX bot_action_runs_rate_idx ON bot_action_runs (workspace_id, action_id, contact_id, created_at DESC)',
    );
    await queryRunner.query(
      'CREATE INDEX bot_action_runs_conversation_idx ON bot_action_runs (workspace_id, conversation_id, created_at DESC)',
    );
    await queryRunner.query(
      'CREATE TABLE bot_action_receipts (\n' +
        '  id uuid NOT NULL DEFAULT uuidv7(),\n' +
        '  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,\n' +
        '  run_id uuid NOT NULL,\n' +
        '  action_id uuid NOT NULL,\n' +
        '  action_version integer NOT NULL,\n' +
        "  status text NOT NULL CHECK (status IN ('verified', 'unknown', 'failed')),\n" +
        '  idempotency_key text NOT NULL,\n' +
        "  evidence_source text NOT NULL CHECK (evidence_source = 'readback'),\n" +
        '  upstream_status integer CHECK (upstream_status BETWEEN 100 AND 599),\n' +
        '  verified_at timestamptz,\n' +
        "  result jsonb NOT NULL DEFAULT '{}'::jsonb,\n" +
        '  created_at timestamptz NOT NULL DEFAULT now(),\n' +
        '  PRIMARY KEY (id),\n' +
        '  UNIQUE (workspace_id, run_id),\n' +
        '  FOREIGN KEY (run_id, workspace_id, action_id, action_version) REFERENCES bot_action_runs(id, workspace_id, action_id, action_version) ON DELETE CASCADE,\n' +
        '  FOREIGN KEY (workspace_id, action_id, action_version) REFERENCES bot_action_versions(workspace_id, action_id, version) ON DELETE CASCADE\n' +
        ')',
    );
    await queryRunner.query(
      "CREATE FUNCTION reject_bot_action_receipt_update() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'bot action receipts are immutable'; RETURN NEW; END; $$",
    );
    await queryRunner.query(
      'CREATE TRIGGER bot_action_receipts_immutable BEFORE UPDATE ON bot_action_receipts FOR EACH ROW EXECUTE FUNCTION reject_bot_action_receipt_update()',
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TRIGGER bot_action_receipts_immutable ON bot_action_receipts');
    await queryRunner.query('DROP FUNCTION reject_bot_action_receipt_update()');
    await queryRunner.query('DROP TABLE bot_action_receipts');
    await queryRunner.query('DROP INDEX bot_action_runs_conversation_idx');
    await queryRunner.query('DROP INDEX bot_action_runs_rate_idx');
    await queryRunner.query('DROP TABLE bot_action_runs');
    await queryRunner.query('DROP INDEX conversations_id_workspace_id_key');
    await queryRunner.query('DROP TABLE bot_action_auth_secrets');
    await queryRunner.query('DROP TABLE bot_action_versions');
    await queryRunner.query('DROP TABLE bot_actions');
    await queryRunner.query('DROP TABLE workspace_action_controls');
  }
}
