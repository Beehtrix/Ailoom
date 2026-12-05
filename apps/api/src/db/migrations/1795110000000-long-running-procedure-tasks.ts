// SPDX-License-Identifier: AGPL-3.0-only
import type { MigrationInterface, QueryRunner } from 'typeorm';

export class LongRunningProcedureTasks1795110000000 implements MigrationInterface {
  name = 'LongRunningProcedureTasks1795110000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TYPE "handoff_reason" ADD VALUE IF NOT EXISTS 'task_timeout'`);
    await queryRunner.query(`ALTER TYPE "handoff_reason" ADD VALUE IF NOT EXISTS 'task_failure'`);
    await queryRunner.query(
      `ALTER TABLE bot_procedure_runs
         DROP CONSTRAINT bot_procedure_runs_status_check,
         ADD CONSTRAINT bot_procedure_runs_status_check
           CHECK (status IN (
             'running', 'waiting_input', 'waiting_confirmation', 'waiting_approval',
             'waiting_external', 'paused', 'completed', 'failed', 'cancelled', 'handed_off'
           )),
         ADD COLUMN external_wait_event_type text,
         ADD COLUMN next_due_at timestamptz,
         ADD COLUMN retry_count integer NOT NULL DEFAULT 0 CHECK (retry_count >= 0),
         ADD COLUMN retry_budget integer NOT NULL DEFAULT 3 CHECK (retry_budget BETWEEN 0 AND 5),
         ADD COLUMN follow_up_due_at timestamptz,
         ADD COLUMN follow_up_count integer NOT NULL DEFAULT 0 CHECK (follow_up_count BETWEEN 0 AND 3)`,
    );
    await queryRunner.query('DROP INDEX bot_procedure_active_conversation_idx');
    await queryRunner.query(
      `CREATE UNIQUE INDEX bot_procedure_active_conversation_idx
         ON bot_procedure_runs (workspace_id, conversation_id)
         WHERE status IN (
           'running', 'waiting_input', 'waiting_confirmation', 'waiting_approval',
           'waiting_external', 'paused'
         )`,
    );
    await queryRunner.query(
      `CREATE INDEX bot_procedure_runs_due_idx
         ON bot_procedure_runs (next_due_at, deadline)
         WHERE status IN ('running', 'waiting_external')`,
    );
    await queryRunner.query(
      `CREATE TABLE bot_procedure_followup_preferences (
         workspace_id uuid NOT NULL,
         contact_id uuid NOT NULL,
         email_enabled boolean NOT NULL DEFAULT false,
         updated_at timestamptz NOT NULL DEFAULT now(),
         PRIMARY KEY (workspace_id, contact_id),
         FOREIGN KEY (contact_id, workspace_id)
           REFERENCES contacts(id, workspace_id) ON DELETE CASCADE
       )`,
    );
    await queryRunner.query(
      `CREATE TABLE bot_procedure_external_events (
         id uuid NOT NULL DEFAULT uuidv7(),
         workspace_id uuid NOT NULL,
         run_id uuid NOT NULL,
         event_id text NOT NULL CHECK (length(event_id) BETWEEN 1 AND 200),
         event_type text NOT NULL CHECK (length(event_type) BETWEEN 2 AND 80),
         status text NOT NULL DEFAULT 'pending'
           CHECK (status IN ('pending', 'processing', 'processed', 'ignored')),
         attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
         locked_at timestamptz,
         received_at timestamptz NOT NULL DEFAULT now(),
         processed_at timestamptz,
         PRIMARY KEY (id),
         UNIQUE (workspace_id, run_id, event_id),
         FOREIGN KEY (run_id, workspace_id)
           REFERENCES bot_procedure_runs(id, workspace_id) ON DELETE CASCADE
       )`,
    );
    await queryRunner.query(
      `CREATE INDEX bot_procedure_external_events_pending_idx
         ON bot_procedure_external_events (received_at, id)
         WHERE status IN ('pending', 'processing')`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP INDEX bot_procedure_external_events_pending_idx');
    await queryRunner.query('DROP TABLE bot_procedure_external_events');
    await queryRunner.query('DROP TABLE bot_procedure_followup_preferences');
    await queryRunner.query('DROP INDEX bot_procedure_runs_due_idx');
    await queryRunner.query('DROP INDEX bot_procedure_active_conversation_idx');
    await queryRunner.query(
      `UPDATE bot_procedure_runs
          SET status = 'paused', external_wait_event_type = NULL, next_due_at = NULL
        WHERE status = 'waiting_external'`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX bot_procedure_active_conversation_idx
         ON bot_procedure_runs (workspace_id, conversation_id)
         WHERE status IN (
           'running', 'waiting_input', 'waiting_confirmation', 'waiting_approval', 'paused'
         )`,
    );
    await queryRunner.query(
      `ALTER TABLE bot_procedure_runs
         DROP CONSTRAINT bot_procedure_runs_status_check,
         ADD CONSTRAINT bot_procedure_runs_status_check
           CHECK (status IN (
             'running', 'waiting_input', 'waiting_confirmation', 'waiting_approval',
             'paused', 'completed', 'failed', 'cancelled', 'handed_off'
           )),
         DROP COLUMN follow_up_count,
         DROP COLUMN follow_up_due_at,
         DROP COLUMN retry_budget,
         DROP COLUMN retry_count,
         DROP COLUMN next_due_at,
         DROP COLUMN external_wait_event_type`,
    );
  }
}
