// SPDX-License-Identifier: AGPL-3.0-only
import { Injectable } from '@nestjs/common';
import { DataSource, type EntityManager } from 'typeorm';

import type {
  ImprovementIssueType,
  ImprovementSourceType,
  ImprovementSuggestion,
  ImprovementSuggestionKind,
} from '@app/shared';

import type { WorkspaceId } from '../../db/ids';

export interface ImprovementIssueRow {
  issue_type: ImprovementIssueType;
  source_type: ImprovementSourceType;
  source_id: string;
  conversation_id: string;
  bot_id: string;
  bot_name: string;
  text: string;
  created_at: Date;
  procedure_id: string | null;
  procedure_name: string | null;
  procedure_version: number | null;
}

export interface ImprovementGroupRow {
  id: string;
  bot_id: string;
  issue_type: ImprovementIssueType;
  label: string;
  custom_label: boolean;
  created_at: Date;
  updated_at: Date;
  source_type?: ImprovementSourceType;
  source_id?: string;
}

export interface ImprovementReviewRow {
  group_id: string;
  note: string;
  reviewed_by: string;
  reviewed_at: Date;
}

export interface ImprovementSuggestionRow {
  id: string;
  group_id: string;
  bot_id: string;
  kind: ImprovementSuggestionKind;
  title: string;
  detail: string;
  status: ImprovementSuggestion['status'];
  created_at: Date;
  reviewed_at: Date | null;
  reject_reason: string | null;
  linked_at: Date | null;
  linked_resource_type: ImprovementSuggestion['linkedResourceType'];
  linked_resource_id: string | null;
  linked_resource_version: number | null;
}

export interface ImprovementSourceIdentity {
  bot_id: string;
  conversation_id: string;
}

/** Tenant-scoped reads and audited-state writes for reviewed improvement groups. */
@Injectable()
export class ImprovementsRepository {
  constructor(private readonly ds: DataSource) {}

  transaction<T>(work: (manager: EntityManager) => Promise<T>): Promise<T> {
    return this.ds.transaction(work);
  }

  async botExists(workspaceId: WorkspaceId, botId: string): Promise<boolean> {
    const rows = await this.ds.query<{ present: boolean }[]>(
      'SELECT EXISTS (SELECT 1 FROM bots WHERE workspace_id = $1 AND id = $2) AS present',
      [workspaceId, botId],
    );
    return rows[0]?.present ?? false;
  }

  async listIssues(
    workspaceId: WorkspaceId,
    from: Date,
    toExclusive: Date,
    botId: string | undefined,
  ): Promise<ImprovementIssueRow[]> {
    return this.ds.query<ImprovementIssueRow[]>(
      `WITH unanswered AS (
         SELECT 'unanswered_question'::text AS issue_type, 'message'::text AS source_type,
                m.id AS source_id, m.conversation_id, c.bot_id, b.name AS bot_name,
                left(m.content, 500) AS text, m.created_at,
                NULL::uuid AS procedure_id, NULL::text AS procedure_name, NULL::int AS procedure_version
           FROM messages m
           JOIN conversations c ON c.workspace_id = m.workspace_id AND c.id = m.conversation_id
           JOIN bots b ON b.workspace_id = c.workspace_id AND b.id = c.bot_id
           JOIN LATERAL (
             SELECT t.decision_reason
               FROM generation_traces t
              WHERE t.workspace_id = m.workspace_id AND t.trigger_message_id = m.id
                AND t.origin = 'widget' AND t.decision = 'escalated'
                AND t.decision_reason IN ('top_score_below_threshold', 'no_knowledge')
              ORDER BY t.created_at DESC LIMIT 1
           ) t ON true
          WHERE m.workspace_id = $1 AND m.role = 'visitor'
            AND m.created_at >= $2 AND m.created_at < $3
            AND ($4::uuid IS NULL OR c.bot_id = $4)
          ORDER BY m.created_at DESC LIMIT 500
       ), procedure_failures AS (
         SELECT 'procedure_failure'::text AS issue_type, 'procedure_run'::text AS source_type,
                r.id AS source_id, r.conversation_id, r.bot_id, b.name AS bot_name,
                left(coalesce(v.content, p.name || ': ' || coalesce(r.outcome, 'unknown')), 500) AS text,
                coalesce(r.finished_at, r.updated_at) AS created_at,
                p.id AS procedure_id, p.name AS procedure_name, r.procedure_version
           FROM bot_procedure_runs r
           JOIN bots b ON b.workspace_id = r.workspace_id AND b.id = r.bot_id
           JOIN bot_procedures p
             ON p.workspace_id = r.workspace_id AND p.bot_id = r.bot_id AND p.id = r.procedure_id
           LEFT JOIN LATERAL (
             SELECT m.content FROM messages m
              WHERE m.workspace_id = r.workspace_id AND m.conversation_id = r.conversation_id
                AND m.role = 'visitor' AND m.created_at <= r.created_at
              ORDER BY m.created_at DESC, m.id DESC LIMIT 1
           ) v ON true
          WHERE r.workspace_id = $1
            AND (r.status = 'failed' OR r.verification_status = 'failed')
            AND coalesce(r.finished_at, r.updated_at) >= $2
            AND coalesce(r.finished_at, r.updated_at) < $3
            AND ($4::uuid IS NULL OR r.bot_id = $4)
          ORDER BY coalesce(r.finished_at, r.updated_at) DESC LIMIT 500
       ), handoff_counts AS (
         SELECT c.*,
                count(*) OVER (PARTITION BY c.workspace_id, c.contact_id) AS contact_handoffs
           FROM conversations c
           WHERE c.workspace_id = $1 AND c.contact_id IS NOT NULL AND c.handoff_requested_at IS NOT NULL
            AND c.created_at >= $2 AND c.created_at < $3
            AND ($4::uuid IS NULL OR c.bot_id = $4)
       ), repeated_handoffs AS (
         SELECT 'repeated_handoff'::text AS issue_type, 'conversation'::text AS source_type,
                c.id AS source_id, c.id AS conversation_id, c.bot_id, b.name AS bot_name,
                left(coalesce(v.content, c.handoff_reason::text, 'Repeated support handoff'), 500) AS text,
                c.handoff_requested_at AS created_at,
                NULL::uuid AS procedure_id, NULL::text AS procedure_name, NULL::int AS procedure_version
           FROM handoff_counts c
           JOIN bots b ON b.workspace_id = c.workspace_id AND b.id = c.bot_id
           LEFT JOIN LATERAL (
             SELECT m.content FROM messages m
              WHERE m.workspace_id = c.workspace_id AND m.conversation_id = c.id
                AND m.role = 'visitor'
              ORDER BY m.created_at DESC, m.id DESC LIMIT 1
           ) v ON true
          WHERE c.contact_handoffs >= 2
          ORDER BY c.handoff_requested_at DESC LIMIT 500
       ), complaints AS (
         SELECT 'customer_complaint'::text AS issue_type, 'message'::text AS source_type,
                m.id AS source_id, m.conversation_id, c.bot_id, b.name AS bot_name,
                left(coalesce(v.content, m.content), 500) AS text,
                coalesce(m.feedback_at, m.created_at) AS created_at,
                NULL::uuid AS procedure_id, NULL::text AS procedure_name, NULL::int AS procedure_version
           FROM messages m
           JOIN conversations c ON c.workspace_id = m.workspace_id AND c.id = m.conversation_id
           JOIN bots b ON b.workspace_id = c.workspace_id AND b.id = c.bot_id
           LEFT JOIN LATERAL (
             SELECT visitor.content FROM messages visitor
              WHERE visitor.workspace_id = m.workspace_id AND visitor.conversation_id = m.conversation_id
                AND visitor.role = 'visitor' AND visitor.created_at <= m.created_at
              ORDER BY visitor.created_at DESC, visitor.id DESC LIMIT 1
           ) v ON true
          WHERE m.workspace_id = $1 AND m.role = 'ai' AND m.feedback = -1
            AND coalesce(m.feedback_at, m.created_at) >= $2
            AND coalesce(m.feedback_at, m.created_at) < $3
            AND ($4::uuid IS NULL OR c.bot_id = $4)
          ORDER BY coalesce(m.feedback_at, m.created_at) DESC LIMIT 500
       )
       SELECT * FROM unanswered
       UNION ALL SELECT * FROM procedure_failures
       UNION ALL SELECT * FROM repeated_handoffs
       UNION ALL SELECT * FROM complaints
       ORDER BY created_at DESC, source_id DESC`,
      [workspaceId, from, toExclusive, botId ?? null],
    );
  }

  async listAssignments(
    workspaceId: WorkspaceId,
    issues: Pick<ImprovementIssueRow, 'source_type' | 'source_id'>[],
  ): Promise<ImprovementGroupRow[]> {
    if (issues.length === 0) return [];
    const rows = await this.ds.query<ImprovementGroupRow[]>(
      `WITH requested AS (
         SELECT * FROM unnest($2::text[], $3::uuid[]) AS item(source_type, source_id)
       )
       SELECT g.id, g.bot_id, g.issue_type, g.label, g.custom_label, g.created_at, g.updated_at,
              a.source_type, a.source_id
         FROM support_improvement_group_assignments a
         JOIN requested r ON r.source_type = a.source_type AND r.source_id = a.source_id
         JOIN support_improvement_groups g
           ON g.workspace_id = a.workspace_id AND g.id = a.group_id
        WHERE a.workspace_id = $1`,
      [
        workspaceId,
        issues.map((issue) => issue.source_type),
        issues.map((issue) => issue.source_id),
      ],
    );
    return rows;
  }

  async upsertAutomaticGroups(
    workspaceId: WorkspaceId,
    groups: Pick<ImprovementGroupRow, 'id' | 'bot_id' | 'issue_type' | 'label'>[],
  ): Promise<void> {
    if (groups.length === 0) return;
    const values: unknown[] = [];
    const tuples = groups.map((group, index) => {
      const offset = index * 5;
      values.push(workspaceId, group.id, group.bot_id, group.issue_type, group.label);
      return `($${String(offset + 1)}::uuid, $${String(offset + 2)}::uuid,
              $${String(offset + 3)}::uuid, $${String(offset + 4)}::text,
              $${String(offset + 5)}::text, false)`;
    });
    await this.ds.query(
      `INSERT INTO support_improvement_groups (workspace_id, id, bot_id, issue_type, label, custom_label)
       VALUES ${tuples.join(', ')}
       ON CONFLICT (workspace_id, id) DO NOTHING`,
      values,
    );
  }

  async groupsByIds(workspaceId: WorkspaceId, ids: string[]): Promise<ImprovementGroupRow[]> {
    if (ids.length === 0) return [];
    return this.ds.query<ImprovementGroupRow[]>(
      `SELECT id, bot_id, issue_type, label, custom_label, created_at, updated_at
         FROM support_improvement_groups WHERE workspace_id = $1 AND id = ANY($2::uuid[])`,
      [workspaceId, ids],
    );
  }

  async reviewsByGroupIds(
    workspaceId: WorkspaceId,
    ids: string[],
  ): Promise<ImprovementReviewRow[]> {
    if (ids.length === 0) return [];
    return this.ds.query<ImprovementReviewRow[]>(
      `SELECT group_id, note, reviewed_by, reviewed_at
         FROM support_improvement_group_reviews
        WHERE workspace_id = $1 AND group_id = ANY($2::uuid[])`,
      [workspaceId, ids],
    );
  }

  async suggestionsByGroupIds(
    workspaceId: WorkspaceId,
    ids: string[],
  ): Promise<ImprovementSuggestionRow[]> {
    if (ids.length === 0) return [];
    return this.ds.query<ImprovementSuggestionRow[]>(
      `SELECT id, group_id, bot_id, kind, title, detail, status, created_at, reviewed_at,
              reject_reason, linked_at, linked_resource_type, linked_resource_id,
              linked_resource_version
         FROM support_improvement_suggestions
        WHERE workspace_id = $1 AND group_id = ANY($2::uuid[])
        ORDER BY created_at DESC`,
      [workspaceId, ids],
    );
  }

  async updateGroupLabel(
    workspaceId: WorkspaceId,
    groupId: string,
    label: string,
    actorUserId: string,
    manager: EntityManager,
  ): Promise<boolean> {
    const rows = await manager.query<{ id: string }[]>(
      `UPDATE support_improvement_groups
          SET label = $3, custom_label = true, updated_by = $4, updated_at = now()
        WHERE workspace_id = $1 AND id = $2 RETURNING id`,
      [workspaceId, groupId, label, actorUserId],
    );
    return rows.length > 0;
  }

  async group(
    workspaceId: WorkspaceId,
    groupId: string,
    manager?: EntityManager,
  ): Promise<ImprovementGroupRow | null> {
    const query = manager ?? this.ds;
    const rows = await query.query<ImprovementGroupRow[]>(
      `SELECT id, bot_id, issue_type, label, custom_label, created_at, updated_at
         FROM support_improvement_groups WHERE workspace_id = $1 AND id = $2`,
      [workspaceId, groupId],
    );
    return rows[0] ?? null;
  }

  async createManualGroup(input: {
    workspaceId: WorkspaceId;
    botId: string;
    issueType: ImprovementIssueType;
    label: string;
    actorUserId: string;
    manager: EntityManager;
  }): Promise<string> {
    const rows = await input.manager.query<{ id: string }[]>(
      `INSERT INTO support_improvement_groups
         (workspace_id, bot_id, issue_type, label, custom_label, created_by, updated_by)
       VALUES ($1, $2, $3, $4, true, $5, $5) RETURNING id`,
      [input.workspaceId, input.botId, input.issueType, input.label, input.actorUserId],
    );
    const id = rows[0]?.id;
    if (id === undefined) throw new Error('The improvement group insert did not return an id.');
    return id;
  }

  async saveAssignment(input: {
    workspaceId: WorkspaceId;
    sourceType: ImprovementSourceType;
    sourceId: string;
    groupId: string;
    actorUserId: string;
    manager: EntityManager;
  }): Promise<void> {
    await input.manager.query(
      `INSERT INTO support_improvement_group_assignments
         (workspace_id, source_type, source_id, group_id, assigned_by)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (workspace_id, source_type, source_id) DO UPDATE
         SET group_id = EXCLUDED.group_id, assigned_by = EXCLUDED.assigned_by, assigned_at = now()`,
      [input.workspaceId, input.sourceType, input.sourceId, input.groupId, input.actorUserId],
    );
  }

  async sourceIdentity(
    workspaceId: WorkspaceId,
    issueType: ImprovementIssueType,
    sourceType: ImprovementSourceType,
    sourceId: string,
  ): Promise<ImprovementSourceIdentity | null> {
    const rows = await this.ds.query<ImprovementSourceIdentity[]>(
      `SELECT c.bot_id, c.id AS conversation_id
         FROM conversations c
         LEFT JOIN messages m
           ON m.workspace_id = c.workspace_id AND m.conversation_id = c.id AND m.id = $4
         LEFT JOIN bot_procedure_runs r
           ON r.workspace_id = c.workspace_id AND r.conversation_id = c.id AND r.id = $4
        WHERE c.workspace_id = $1 AND c.id = CASE WHEN $2 = 'conversation'
             THEN $4::uuid ELSE coalesce(m.conversation_id, r.conversation_id) END
          AND (($2 = 'message' AND m.id IS NOT NULL
                 AND (($3 = 'unanswered_question' AND m.role = 'visitor')
                   OR ($3 = 'customer_complaint' AND m.role = 'ai' AND m.feedback = -1)))
            OR ($2 = 'procedure_run' AND r.id IS NOT NULL
                 AND (r.status = 'failed' OR r.verification_status = 'failed'))
            OR ($2 = 'conversation' AND c.handoff_requested_at IS NOT NULL
                 AND $3 = 'repeated_handoff'
                 AND (SELECT count(*) FROM conversations c2
                       WHERE c2.workspace_id = c.workspace_id
                         AND c2.contact_id = c.contact_id
                         AND c2.contact_id IS NOT NULL AND c2.handoff_requested_at IS NOT NULL) >= 2))`,
      [workspaceId, sourceType, issueType, sourceId],
    );
    return rows[0] ?? null;
  }

  async saveGroupReview(input: {
    workspaceId: WorkspaceId;
    groupId: string;
    note: string;
    actorUserId: string;
    manager: EntityManager;
  }): Promise<void> {
    await input.manager.query(
      `INSERT INTO support_improvement_group_reviews (workspace_id, group_id, note, reviewed_by)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (workspace_id, group_id) DO UPDATE
         SET note = EXCLUDED.note, reviewed_by = EXCLUDED.reviewed_by, reviewed_at = now()`,
      [input.workspaceId, input.groupId, input.note, input.actorUserId],
    );
  }

  async hasGroupReview(
    workspaceId: WorkspaceId,
    groupId: string,
    manager: EntityManager,
  ): Promise<boolean> {
    const rows = await manager.query<{ present: boolean }[]>(
      `SELECT EXISTS (
         SELECT 1 FROM support_improvement_group_reviews
          WHERE workspace_id = $1 AND group_id = $2
       ) AS present`,
      [workspaceId, groupId],
    );
    return rows[0]?.present ?? false;
  }

  async createSuggestion(input: {
    workspaceId: WorkspaceId;
    groupId: string;
    botId: string;
    kind: ImprovementSuggestionKind;
    title: string;
    detail: string;
    actorUserId: string;
    manager: EntityManager;
  }): Promise<ImprovementSuggestionRow> {
    const rows = await input.manager.query<ImprovementSuggestionRow[]>(
      `INSERT INTO support_improvement_suggestions
         (workspace_id, group_id, bot_id, kind, title, detail, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING id, group_id, bot_id, kind, title, detail, status, created_at, reviewed_at,
                 reject_reason, linked_at, linked_resource_type, linked_resource_id,
                 linked_resource_version`,
      [
        input.workspaceId,
        input.groupId,
        input.botId,
        input.kind,
        input.title,
        input.detail,
        input.actorUserId,
      ],
    );
    const row = rows[0];
    if (row === undefined) throw new Error('The improvement suggestion insert returned no row.');
    return row;
  }

  async suggestionForUpdate(
    workspaceId: WorkspaceId,
    suggestionId: string,
    manager: EntityManager,
  ): Promise<ImprovementSuggestionRow | null> {
    const rows = await manager.query<ImprovementSuggestionRow[]>(
      `SELECT id, group_id, bot_id, kind, title, detail, status, created_at, reviewed_at,
              reject_reason, linked_at, linked_resource_type, linked_resource_id,
              linked_resource_version
         FROM support_improvement_suggestions
        WHERE workspace_id = $1 AND id = $2 FOR UPDATE`,
      [workspaceId, suggestionId],
    );
    return rows[0] ?? null;
  }

  async setSuggestionDecision(input: {
    workspaceId: WorkspaceId;
    suggestionId: string;
    status: 'approved' | 'rejected';
    actorUserId: string;
    reason: string | null;
    manager: EntityManager;
  }): Promise<void> {
    await input.manager.query(
      `UPDATE support_improvement_suggestions
          SET status = $3, reviewed_by = $4, reviewed_at = now(), reject_reason = $5,
              updated_at = now()
        WHERE workspace_id = $1 AND id = $2`,
      [input.workspaceId, input.suggestionId, input.status, input.actorUserId, input.reason],
    );
  }

  async linkSuggestion(input: {
    workspaceId: WorkspaceId;
    suggestionId: string;
    resourceType: NonNullable<ImprovementSuggestion['linkedResourceType']>;
    resourceId: string;
    resourceVersion: number | undefined;
    manager: EntityManager;
  }): Promise<void> {
    await input.manager.query(
      `UPDATE support_improvement_suggestions
          SET status = 'linked', linked_resource_type = $3, linked_resource_id = $4,
              linked_resource_version = $5, linked_at = now(), updated_at = now()
        WHERE workspace_id = $1 AND id = $2`,
      [
        input.workspaceId,
        input.suggestionId,
        input.resourceType,
        input.resourceId,
        input.resourceVersion ?? null,
      ],
    );
  }

  async resourceExists(input: {
    workspaceId: WorkspaceId;
    botId: string;
    kind: ImprovementSuggestionKind;
    resourceType: NonNullable<ImprovementSuggestion['linkedResourceType']>;
    resourceId: string;
    resourceVersion: number | undefined;
    manager: EntityManager;
  }): Promise<boolean> {
    const sql =
      input.resourceType === 'knowledge_source'
        ? `SELECT EXISTS (
             SELECT 1 FROM knowledge_sources
              WHERE workspace_id = $1 AND bot_id = $2 AND id = $3
           ) AS present`
        : input.resourceType === 'procedure_version'
          ? `SELECT EXISTS (
               SELECT 1 FROM bot_procedure_versions v
               JOIN bot_procedures p
                 ON p.workspace_id = v.workspace_id AND p.id = v.procedure_id AND p.bot_id = v.bot_id
                WHERE v.workspace_id = $1 AND v.bot_id = $2 AND v.procedure_id = $3
                  AND v.version = $4 AND v.state = 'published'
             ) AS present`
          : `SELECT EXISTS (
               SELECT 1 FROM eval_cases c
               JOIN eval_datasets d ON d.workspace_id = c.workspace_id AND d.id = c.dataset_id
                WHERE c.workspace_id = $1 AND d.bot_id = $2 AND c.id = $3
             ) AS present`;
    const params =
      input.resourceType === 'procedure_version'
        ? [input.workspaceId, input.botId, input.resourceId, input.resourceVersion]
        : [input.workspaceId, input.botId, input.resourceId];
    const rows = await input.manager.query<{ present: boolean }[]>(sql, params);
    return rows[0]?.present ?? false;
  }
}
