// SPDX-License-Identifier: AGPL-3.0-only
import type { MigrationInterface, QueryRunner } from 'typeorm';

export class Improvements1795100000000 implements MigrationInterface {
  name = 'Improvements1795100000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE support_improvement_groups (
         id uuid NOT NULL DEFAULT uuidv7(),
         workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
         bot_id uuid NOT NULL,
         issue_type text NOT NULL CHECK (issue_type IN (
           'unanswered_question', 'procedure_failure', 'repeated_handoff', 'customer_complaint'
         )),
         label varchar(160) NOT NULL,
         custom_label boolean NOT NULL DEFAULT false,
         created_by uuid REFERENCES users(id) ON DELETE SET NULL,
         updated_by uuid REFERENCES users(id) ON DELETE SET NULL,
         created_at timestamptz NOT NULL DEFAULT now(),
         updated_at timestamptz NOT NULL DEFAULT now(),
         PRIMARY KEY (workspace_id, id),
         FOREIGN KEY (bot_id, workspace_id) REFERENCES bots(id, workspace_id) ON DELETE CASCADE
       )`,
    );
    await queryRunner.query(
      `CREATE TABLE support_improvement_group_assignments (
         workspace_id uuid NOT NULL,
         source_type text NOT NULL CHECK (source_type IN ('message', 'procedure_run', 'conversation')),
         source_id uuid NOT NULL,
         group_id uuid NOT NULL,
         assigned_by uuid REFERENCES users(id) ON DELETE SET NULL,
         assigned_at timestamptz NOT NULL DEFAULT now(),
         PRIMARY KEY (workspace_id, source_type, source_id),
         FOREIGN KEY (workspace_id, group_id)
           REFERENCES support_improvement_groups(workspace_id, id) ON DELETE CASCADE
       )`,
    );
    await queryRunner.query(
      `CREATE INDEX support_improvement_assignments_group_idx
         ON support_improvement_group_assignments (workspace_id, group_id)`,
    );
    await queryRunner.query(
      `CREATE TABLE support_improvement_group_reviews (
         workspace_id uuid NOT NULL,
         group_id uuid NOT NULL,
         note varchar(1000) NOT NULL DEFAULT '',
         reviewed_by uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
         reviewed_at timestamptz NOT NULL DEFAULT now(),
         PRIMARY KEY (workspace_id, group_id),
         FOREIGN KEY (workspace_id, group_id)
           REFERENCES support_improvement_groups(workspace_id, id) ON DELETE CASCADE
       )`,
    );
    await queryRunner.query(
      `CREATE TABLE support_improvement_suggestions (
         id uuid NOT NULL DEFAULT uuidv7(),
         workspace_id uuid NOT NULL,
         group_id uuid NOT NULL,
         bot_id uuid NOT NULL,
         kind text NOT NULL CHECK (kind IN ('knowledge_edit', 'procedure_edit', 'regression_case')),
         title varchar(160) NOT NULL,
         detail varchar(4000) NOT NULL DEFAULT '',
         status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'approved', 'rejected', 'linked')),
         created_by uuid REFERENCES users(id) ON DELETE SET NULL,
         reviewed_by uuid REFERENCES users(id) ON DELETE SET NULL,
         reviewed_at timestamptz,
         reject_reason varchar(500),
         linked_resource_type text CHECK (linked_resource_type IS NULL OR linked_resource_type IN (
           'knowledge_source', 'procedure_version', 'eval_case'
         )),
         linked_resource_id uuid,
         linked_resource_version integer CHECK (linked_resource_version IS NULL OR linked_resource_version > 0),
         linked_at timestamptz,
         created_at timestamptz NOT NULL DEFAULT now(),
         updated_at timestamptz NOT NULL DEFAULT now(),
         PRIMARY KEY (id),
         FOREIGN KEY (workspace_id, group_id)
           REFERENCES support_improvement_groups(workspace_id, id) ON DELETE CASCADE,
         FOREIGN KEY (bot_id, workspace_id) REFERENCES bots(id, workspace_id) ON DELETE CASCADE,
         CHECK (
           (linked_resource_type IS NULL AND linked_resource_id IS NULL
             AND linked_resource_version IS NULL AND linked_at IS NULL)
           OR (linked_resource_type = 'procedure_version' AND linked_resource_id IS NOT NULL
             AND linked_resource_version IS NOT NULL AND linked_at IS NOT NULL)
           OR (linked_resource_type IS NOT NULL AND linked_resource_type <> 'procedure_version'
             AND linked_resource_id IS NOT NULL AND linked_resource_version IS NULL
             AND linked_at IS NOT NULL)
         ),
         CHECK (status <> 'linked' OR linked_resource_id IS NOT NULL),
         CHECK (
           linked_resource_type IS NULL
           OR (kind = 'knowledge_edit' AND linked_resource_type = 'knowledge_source')
           OR (kind = 'procedure_edit' AND linked_resource_type = 'procedure_version')
           OR (kind = 'regression_case' AND linked_resource_type = 'eval_case')
         )
       )`,
    );
    await queryRunner.query(
      `CREATE INDEX support_improvement_suggestions_group_idx
         ON support_improvement_suggestions (workspace_id, group_id, created_at DESC)`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP INDEX support_improvement_suggestions_group_idx');
    await queryRunner.query('DROP TABLE support_improvement_suggestions');
    await queryRunner.query('DROP TABLE support_improvement_group_reviews');
    await queryRunner.query('DROP INDEX support_improvement_assignments_group_idx');
    await queryRunner.query('DROP TABLE support_improvement_group_assignments');
    await queryRunner.query('DROP TABLE support_improvement_groups');
  }
}
