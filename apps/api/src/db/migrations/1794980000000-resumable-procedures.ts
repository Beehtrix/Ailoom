// SPDX-License-Identifier: AGPL-3.0-only
import type { MigrationInterface, QueryRunner } from 'typeorm';

export class ResumableProcedures1794980000000 implements MigrationInterface {
  name = 'ResumableProcedures1794980000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      'CREATE TABLE bot_procedures (\n' +
        '  id uuid NOT NULL DEFAULT uuidv7(),\n' +
        '  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,\n' +
        '  bot_id uuid NOT NULL,\n' +
        '  name text NOT NULL,\n' +
        '  draft_version integer,\n' +
        '  published_version integer,\n' +
        '  enabled boolean NOT NULL DEFAULT false,\n' +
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
      'CREATE INDEX bot_procedures_bot_idx ON bot_procedures (workspace_id, bot_id, enabled) WHERE archived_at IS NULL',
    );
    await queryRunner.query(
      'CREATE TABLE bot_procedure_versions (\n' +
        '  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,\n' +
        '  bot_id uuid NOT NULL,\n' +
        '  procedure_id uuid NOT NULL,\n' +
        '  version integer NOT NULL CHECK (version > 0),\n' +
        "  state text NOT NULL CHECK (state IN ('draft', 'published', 'superseded')),\n" +
        '  config jsonb NOT NULL,\n' +
        '  created_by uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,\n' +
        '  created_at timestamptz NOT NULL DEFAULT now(),\n' +
        '  PRIMARY KEY (workspace_id, procedure_id, version),\n' +
        '  FOREIGN KEY (bot_id, workspace_id) REFERENCES bots(id, workspace_id) ON DELETE CASCADE,\n' +
        '  FOREIGN KEY (procedure_id, workspace_id, bot_id) REFERENCES bot_procedures(id, workspace_id, bot_id) ON DELETE CASCADE\n' +
        ')',
    );
    await queryRunner.query(
      "CREATE UNIQUE INDEX bot_procedure_one_draft_idx ON bot_procedure_versions (workspace_id, procedure_id) WHERE state = 'draft'",
    );
    await queryRunner.query(
      'CREATE TABLE bot_procedure_controls (\n' +
        '  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,\n' +
        '  bot_id uuid NOT NULL,\n' +
        '  enabled boolean NOT NULL DEFAULT false,\n' +
        '  updated_at timestamptz NOT NULL DEFAULT now(),\n' +
        '  PRIMARY KEY (workspace_id, bot_id),\n' +
        '  FOREIGN KEY (bot_id, workspace_id) REFERENCES bots(id, workspace_id) ON DELETE CASCADE\n' +
        ')',
    );
    await queryRunner.query(
      'CREATE TABLE bot_procedure_runs (\n' +
        '  id uuid NOT NULL DEFAULT uuidv7(),\n' +
        '  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,\n' +
        '  bot_id uuid NOT NULL,\n' +
        '  procedure_id uuid NOT NULL,\n' +
        '  procedure_version integer NOT NULL,\n' +
        '  conversation_id uuid NOT NULL,\n' +
        '  contact_id uuid NOT NULL,\n' +
        '  current_step integer NOT NULL DEFAULT 0 CHECK (current_step >= 0),\n' +
        '  variables_ciphertext bytea NOT NULL,\n' +
        '  variables_iv bytea NOT NULL,\n' +
        '  variables_tag bytea NOT NULL,\n' +
        '  variables_key_version integer NOT NULL,\n' +
        "  status text NOT NULL CHECK (status IN ('running', 'waiting_input', 'waiting_confirmation', 'waiting_approval', 'paused', 'completed', 'failed', 'cancelled', 'handed_off')),\n" +
        "  verification_status text NOT NULL DEFAULT 'not_started' CHECK (verification_status IN ('not_started', 'pending', 'verified', 'failed', 'unknown')),\n" +
        '  pending_action_run_id uuid,\n' +
        '  deadline timestamptz NOT NULL,\n' +
        '  outcome text,\n' +
        '  version integer NOT NULL DEFAULT 1 CHECK (version > 0),\n' +
        '  lease_expires_at timestamptz,\n' +
        '  created_at timestamptz NOT NULL DEFAULT now(),\n' +
        '  updated_at timestamptz NOT NULL DEFAULT now(),\n' +
        '  PRIMARY KEY (id),\n' +
        '  UNIQUE (id, workspace_id),\n' +
        '  FOREIGN KEY (bot_id, workspace_id) REFERENCES bots(id, workspace_id) ON DELETE CASCADE,\n' +
        '  FOREIGN KEY (procedure_id, workspace_id, bot_id) REFERENCES bot_procedures(id, workspace_id, bot_id) ON DELETE CASCADE,\n' +
        '  FOREIGN KEY (workspace_id, procedure_id, procedure_version) REFERENCES bot_procedure_versions(workspace_id, procedure_id, version) ON DELETE RESTRICT,\n' +
        '  FOREIGN KEY (conversation_id, workspace_id) REFERENCES conversations(id, workspace_id) ON DELETE CASCADE,\n' +
        '  FOREIGN KEY (contact_id, workspace_id) REFERENCES contacts(id, workspace_id) ON DELETE CASCADE,\n' +
        '  FOREIGN KEY (pending_action_run_id, workspace_id) REFERENCES bot_action_runs(id, workspace_id) ON DELETE SET NULL (pending_action_run_id)\n' +
        ')',
    );
    await queryRunner.query(
      "CREATE UNIQUE INDEX bot_procedure_active_conversation_idx ON bot_procedure_runs (workspace_id, conversation_id) WHERE status IN ('running', 'waiting_input', 'waiting_confirmation', 'waiting_approval', 'paused')",
    );
    await queryRunner.query(
      'CREATE INDEX bot_procedure_runs_bot_idx ON bot_procedure_runs (workspace_id, bot_id, created_at DESC)',
    );
    await queryRunner.query(
      'CREATE TABLE bot_procedure_run_events (\n' +
        '  id uuid NOT NULL DEFAULT uuidv7(),\n' +
        '  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,\n' +
        '  run_id uuid NOT NULL,\n' +
        '  run_version integer NOT NULL,\n' +
        '  event text NOT NULL,\n' +
        '  step_index integer,\n' +
        '  actor_user_id uuid REFERENCES users(id) ON DELETE SET NULL,\n' +
        "  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,\n" +
        '  created_at timestamptz NOT NULL DEFAULT now(),\n' +
        '  PRIMARY KEY (id),\n' +
        '  FOREIGN KEY (run_id, workspace_id) REFERENCES bot_procedure_runs(id, workspace_id) ON DELETE CASCADE\n' +
        ')',
    );
    await queryRunner.query(
      'CREATE INDEX bot_procedure_run_events_timeline_idx ON bot_procedure_run_events (workspace_id, run_id, created_at)',
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP INDEX bot_procedure_run_events_timeline_idx');
    await queryRunner.query('DROP TABLE bot_procedure_run_events');
    await queryRunner.query('DROP INDEX bot_procedure_runs_bot_idx');
    await queryRunner.query('DROP INDEX bot_procedure_active_conversation_idx');
    await queryRunner.query('DROP TABLE bot_procedure_runs');
    await queryRunner.query('DROP TABLE bot_procedure_controls');
    await queryRunner.query('DROP INDEX bot_procedure_one_draft_idx');
    await queryRunner.query('DROP TABLE bot_procedure_versions');
    await queryRunner.query('DROP INDEX bot_procedures_bot_idx');
    await queryRunner.query('DROP TABLE bot_procedures');
  }
}
