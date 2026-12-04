// SPDX-License-Identifier: AGPL-3.0-only
import type { MigrationInterface, QueryRunner } from 'typeorm';

export class TaskQuality1795000000000 implements MigrationInterface {
  name = 'TaskQuality1795000000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE bot_procedure_runs
         ADD COLUMN customer_resolution_feedback smallint,
         ADD COLUMN customer_confirmed_at timestamptz,
         ADD COLUMN finished_at timestamptz,
         ADD CONSTRAINT bot_procedure_runs_customer_feedback_check
           CHECK (customer_resolution_feedback IS NULL OR customer_resolution_feedback IN (-1, 1)),
         ADD CONSTRAINT bot_procedure_runs_attribution_key
           UNIQUE (id, workspace_id, bot_id, conversation_id)`,
    );
    await queryRunner.query(
      `UPDATE bot_procedure_runs
          SET finished_at = updated_at
        WHERE status IN ('completed', 'failed', 'cancelled', 'handed_off')`,
    );
    await queryRunner.query(
      `ALTER TABLE bot_action_runs
         ADD COLUMN procedure_run_id uuid,
         ADD CONSTRAINT bot_action_runs_procedure_run_check
           CHECK (procedure_run_id IS NULL OR conversation_id IS NOT NULL),
         ADD CONSTRAINT bot_action_runs_procedure_run_fkey
           FOREIGN KEY (procedure_run_id, workspace_id, bot_id, conversation_id)
           REFERENCES bot_procedure_runs (id, workspace_id, bot_id, conversation_id)
           ON DELETE SET NULL (procedure_run_id)`,
    );
    await queryRunner.query(
      `CREATE INDEX bot_action_runs_procedure_run_idx
         ON bot_action_runs (workspace_id, procedure_run_id, action_id, action_version)
         WHERE procedure_run_id IS NOT NULL`,
    );
    await queryRunner.query(
      `CREATE TABLE bot_procedure_simulation_runs (
         id uuid NOT NULL DEFAULT uuidv7(),
         workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
         bot_id uuid NOT NULL,
         procedure_id uuid NOT NULL,
         procedure_version integer NOT NULL,
         passed boolean NOT NULL,
         cases_total integer NOT NULL CHECK (cases_total >= 0),
         cases_passed integer NOT NULL CHECK (cases_passed >= 0 AND cases_passed <= cases_total),
         created_by uuid REFERENCES users(id) ON DELETE SET NULL,
         created_at timestamptz NOT NULL DEFAULT now(),
         PRIMARY KEY (id),
         FOREIGN KEY (bot_id, workspace_id) REFERENCES bots(id, workspace_id) ON DELETE CASCADE,
         FOREIGN KEY (procedure_id, workspace_id, bot_id)
           REFERENCES bot_procedures(id, workspace_id, bot_id) ON DELETE CASCADE,
         FOREIGN KEY (workspace_id, procedure_id, procedure_version)
           REFERENCES bot_procedure_versions(workspace_id, procedure_id, version) ON DELETE CASCADE
       )`,
    );
    await queryRunner.query(
      `CREATE INDEX bot_procedure_simulation_runs_version_idx
         ON bot_procedure_simulation_runs (workspace_id, procedure_id, procedure_version, created_at DESC)`,
    );
    await queryRunner.query(
      `CREATE TABLE bot_procedure_reviews (
         id uuid NOT NULL DEFAULT uuidv7(),
         workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
         run_id uuid NOT NULL,
         score text NOT NULL CHECK (score IN ('good', 'mixed', 'poor')),
         reason text NOT NULL CHECK (reason IN (
           'correct_result', 'incomplete_result', 'incorrect_result',
           'unsafe_or_unauthorized', 'handoff_needed', 'other'
         )),
         reviewed_by uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
         created_at timestamptz NOT NULL DEFAULT now(),
         updated_at timestamptz NOT NULL DEFAULT now(),
         PRIMARY KEY (id),
         UNIQUE (workspace_id, run_id),
         FOREIGN KEY (run_id, workspace_id)
           REFERENCES bot_procedure_runs(id, workspace_id) ON DELETE CASCADE
       )`,
    );
    await queryRunner.query(
      `CREATE INDEX bot_procedure_reviews_workspace_updated_idx
         ON bot_procedure_reviews (workspace_id, updated_at DESC)`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP INDEX bot_procedure_reviews_workspace_updated_idx');
    await queryRunner.query('DROP TABLE bot_procedure_reviews');
    await queryRunner.query('DROP INDEX bot_procedure_simulation_runs_version_idx');
    await queryRunner.query('DROP TABLE bot_procedure_simulation_runs');
    await queryRunner.query('DROP INDEX bot_action_runs_procedure_run_idx');
    await queryRunner.query(
      `ALTER TABLE bot_action_runs
         DROP CONSTRAINT bot_action_runs_procedure_run_fkey,
         DROP CONSTRAINT bot_action_runs_procedure_run_check,
         DROP COLUMN procedure_run_id`,
    );
    await queryRunner.query(
      `ALTER TABLE bot_procedure_runs
         DROP CONSTRAINT bot_procedure_runs_attribution_key,
         DROP CONSTRAINT bot_procedure_runs_customer_feedback_check,
         DROP COLUMN finished_at,
         DROP COLUMN customer_confirmed_at,
         DROP COLUMN customer_resolution_feedback`,
    );
  }
}
