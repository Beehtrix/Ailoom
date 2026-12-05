// SPDX-License-Identifier: AGPL-3.0-only
import type { MigrationInterface, QueryRunner } from 'typeorm';

export class ProcedureTaskDueIndexes1795120000000 implements MigrationInterface {
  name = 'ProcedureTaskDueIndexes1795120000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP INDEX bot_procedure_runs_due_idx');
    await queryRunner.query(
      `CREATE INDEX bot_procedure_runs_due_idx
         ON bot_procedure_runs (deadline, next_due_at)
         WHERE status IN (
           'running', 'waiting_input', 'waiting_confirmation', 'waiting_approval',
           'waiting_external', 'paused'
         )`,
    );
    await queryRunner.query(
      `CREATE INDEX bot_procedure_runs_followup_due_idx
         ON bot_procedure_runs (follow_up_due_at, id)
         WHERE follow_up_due_at IS NOT NULL`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP INDEX bot_procedure_runs_followup_due_idx');
    await queryRunner.query('DROP INDEX bot_procedure_runs_due_idx');
    await queryRunner.query(
      `CREATE INDEX bot_procedure_runs_due_idx
         ON bot_procedure_runs (next_due_at, deadline)
         WHERE status IN ('running', 'waiting_external')`,
    );
  }
}
