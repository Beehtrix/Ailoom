// SPDX-License-Identifier: AGPL-3.0-only
import { Injectable } from '@nestjs/common';
import { DataSource, type EntityManager } from 'typeorm';

import type { ProcedureConfig, ProcedureStatus } from '@app/shared';

import type { Sealed } from '../../common/crypto';
import { AppError } from '../../common/errors';
import { asWorkspaceId, type WorkspaceId } from '../../db/ids';

export class ProcedureNotFoundError extends Error {}
export class ProcedureDraftConflictError extends Error {}

export interface ProcedureRow {
  id: string;
  workspace_id: string;
  bot_id: string;
  name: string;
  draft_version: number | null;
  published_version: number | null;
  enabled: boolean;
  archived_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

export interface ProcedureVersionRow {
  workspace_id: string;
  bot_id: string;
  procedure_id: string;
  version: number;
  state: 'draft' | 'published' | 'superseded';
  config: ProcedureConfig;
  created_by: string;
  created_at: Date;
}

export interface ProcedureRunRow {
  id: string;
  workspace_id: string;
  bot_id: string;
  procedure_id: string;
  procedure_version: number;
  conversation_id: string;
  contact_id: string;
  current_step: number;
  status: ProcedureStatus;
  verification_status: 'not_started' | 'pending' | 'verified' | 'failed' | 'unknown';
  pending_action_run_id: string | null;
  deadline: Date;
  external_wait_event_type?: string | null;
  next_due_at?: Date | null;
  retry_count?: number;
  retry_budget?: number;
  follow_up_due_at?: Date | null;
  follow_up_count?: number;
  follow_up_enabled?: boolean;
  last_event?: string | null;
  outcome: string | null;
  variables_ciphertext: Buffer;
  variables_iv: Buffer;
  variables_tag: Buffer;
  variables_key_version: number;
  finished_at?: Date | null;
  customer_resolution_feedback?: -1 | 1 | null;
  customer_confirmed_at?: Date | null;
  version: number;
  lease_expires_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

export interface ProcedureTransition {
  workspaceId: WorkspaceId;
  runId: string;
  expectedVersion: number;
  currentStep: number;
  variables: Sealed;
  status: ProcedureStatus;
  verificationStatus: ProcedureRunRow['verification_status'];
  pendingActionRunId: string | null;
  outcome: string | null;
  leaseExpiresAt: Date | null;
  externalWaitEventType?: string | null;
  nextDueAt?: Date | null;
  retryCount?: number;
  retryBudget?: number;
  event: string;
  actorUserId?: string | null;
  metadata?: Record<string, unknown>;
}

export interface ProcedureExternalEventRow {
  id: string;
  workspace_id: WorkspaceId;
  run_id: string;
  event_id: string;
  event_type: string;
  attempts: number;
}

function queryRows<Row>(value: unknown): Row[] {
  if (!Array.isArray(value)) return [];
  if (value.length === 2 && Array.isArray(value[0])) return value[0] as Row[];
  return value as Row[];
}

@Injectable()
export class ProceduresRepository {
  constructor(private readonly ds: DataSource) {}

  transaction<T>(work: (manager: EntityManager) => Promise<T>): Promise<T> {
    return this.ds.transaction(work);
  }

  async recordSimulationRun(input: {
    workspaceId: WorkspaceId;
    botId: string;
    procedureId: string;
    procedureVersion: number;
    passed: boolean;
    casesTotal: number;
    casesPassed: number;
    createdBy: string | null;
  }): Promise<void> {
    await this.ds.query(
      `INSERT INTO bot_procedure_simulation_runs
         (workspace_id, bot_id, procedure_id, procedure_version, passed,
          cases_total, cases_passed, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        input.workspaceId,
        input.botId,
        input.procedureId,
        input.procedureVersion,
        input.passed,
        input.casesTotal,
        input.casesPassed,
        input.createdBy,
      ],
    );
  }

  async recordCustomerResolutionFeedback(input: {
    workspaceId: WorkspaceId;
    botId: string;
    contactId: string;
    conversationId: string;
    messageId: string;
    rating: -1 | 1;
    manager: EntityManager;
  }): Promise<boolean> {
    const rows = await input.manager.query<
      { id: string; version: number; customer_resolution_feedback: -1 | 1 | null }[]
    >(
      `SELECT r.id, r.version, r.customer_resolution_feedback
         FROM generation_traces t
         JOIN bot_procedure_runs r
          ON r.id::text = t.request_snapshot #>> '{procedure,runId}'
          AND r.workspace_id = t.workspace_id
        WHERE t.workspace_id = $1 AND t.message_id = $2 AND t.conversation_id = $3
          AND t.request_snapshot #>> '{procedure,status}' = 'completed'
          AND r.bot_id = $4 AND r.contact_id = $5
          AND r.conversation_id = $3 AND r.status = 'completed'
          AND r.verification_status = 'verified'
        FOR UPDATE OF r`,
      [input.workspaceId, input.messageId, input.conversationId, input.botId, input.contactId],
    );
    const run = rows[0];
    if (run === undefined) return false;
    if (run.customer_resolution_feedback === input.rating) return true;

    const updated = queryRows<{ id: string; version: number }>(
      await input.manager.query(
        `UPDATE bot_procedure_runs
          SET customer_resolution_feedback = $3::smallint,
              customer_confirmed_at = CASE WHEN $3::smallint = 1 THEN coalesce(customer_confirmed_at, now()) ELSE NULL END,
              version = version + 1, updated_at = now()
        WHERE workspace_id = $1 AND id = $2
        RETURNING id, version`,
        [input.workspaceId, run.id, input.rating],
      ),
    );
    const changed = updated[0];
    if (changed === undefined) return false;
    await input.manager.query(
      `INSERT INTO bot_procedure_run_events
         (workspace_id, run_id, run_version, event, step_index, actor_user_id, metadata)
       SELECT $1, $2, $3, $4, current_step, NULL, '{}'::jsonb
         FROM bot_procedure_runs WHERE workspace_id = $1 AND id = $2`,
      [
        input.workspaceId,
        run.id,
        changed.version,
        input.rating === 1 ? 'customer_confirmed' : 'customer_resolution_rejected',
      ],
    );
    return true;
  }

  async listForBot(workspaceId: WorkspaceId, botId: string): Promise<ProcedureRow[]> {
    return this.ds.query<ProcedureRow[]>(
      'SELECT * FROM bot_procedures WHERE workspace_id = $1 AND bot_id = $2 AND archived_at IS NULL ORDER BY updated_at DESC, id',
      [workspaceId, botId],
    );
  }

  async findForBot(
    workspaceId: WorkspaceId,
    botId: string,
    procedureId: string,
    manager?: EntityManager,
  ): Promise<ProcedureRow | null> {
    const rows = await (manager ?? this.ds).query<ProcedureRow[]>(
      'SELECT * FROM bot_procedures WHERE workspace_id = $1 AND bot_id = $2 AND id = $3 AND archived_at IS NULL',
      [workspaceId, botId, procedureId],
    );
    return rows[0] ?? null;
  }

  async find(workspaceId: WorkspaceId, procedureId: string): Promise<ProcedureRow | null> {
    const rows = await this.ds.query<ProcedureRow[]>(
      'SELECT * FROM bot_procedures WHERE workspace_id = $1 AND id = $2 AND archived_at IS NULL',
      [workspaceId, procedureId],
    );
    return rows[0] ?? null;
  }

  async findVersion(
    workspaceId: WorkspaceId,
    procedureId: string,
    version: number,
    manager?: EntityManager,
  ): Promise<ProcedureVersionRow | null> {
    const rows = await (manager ?? this.ds).query<ProcedureVersionRow[]>(
      'SELECT * FROM bot_procedure_versions WHERE workspace_id = $1 AND procedure_id = $2 AND version = $3',
      [workspaceId, procedureId, version],
    );
    return rows[0] ?? null;
  }

  async listVersions(
    workspaceId: WorkspaceId,
    procedureId: string,
  ): Promise<ProcedureVersionRow[]> {
    return this.ds.query<ProcedureVersionRow[]>(
      'SELECT * FROM bot_procedure_versions WHERE workspace_id = $1 AND procedure_id = $2 ORDER BY version DESC',
      [workspaceId, procedureId],
    );
  }

  async lockForUpdate(
    manager: EntityManager,
    workspaceId: WorkspaceId,
    procedureId: string,
  ): Promise<ProcedureRow | null> {
    const rows = await manager.query<ProcedureRow[]>(
      'SELECT * FROM bot_procedures WHERE workspace_id = $1 AND id = $2 AND archived_at IS NULL FOR UPDATE',
      [workspaceId, procedureId],
    );
    return rows[0] ?? null;
  }

  async createProcedure(
    manager: EntityManager,
    input: {
      id: string;
      workspaceId: WorkspaceId;
      botId: string;
      name: string;
      config: ProcedureConfig;
      actorUserId: string;
    },
  ): Promise<ProcedureRow> {
    const rows = queryRows<ProcedureRow>(
      await manager.query(
        `INSERT INTO bot_procedures (id, workspace_id, bot_id, name, draft_version)
       VALUES ($1, $2, $3, $4, 1) RETURNING *`,
        [input.id, input.workspaceId, input.botId, input.name],
      ),
    );
    const procedure = rows[0];
    if (procedure === undefined) throw new Error('The procedure insert did not return a row.');
    await manager.query(
      `INSERT INTO bot_procedure_versions
         (workspace_id, bot_id, procedure_id, version, state, config, created_by)
       VALUES ($1, $2, $3, 1, 'draft', $4::jsonb, $5)`,
      [input.workspaceId, input.botId, input.id, JSON.stringify(input.config), input.actorUserId],
    );
    return procedure;
  }

  async saveDraft(
    manager: EntityManager,
    input: {
      workspaceId: WorkspaceId;
      botId: string;
      procedureId: string;
      config: ProcedureConfig;
      actorUserId: string;
    },
  ): Promise<ProcedureRow> {
    const procedure = await this.lockForUpdate(manager, input.workspaceId, input.procedureId);
    if (procedure === null) throw new ProcedureNotFoundError();
    if (procedure.bot_id !== input.botId) throw new ProcedureNotFoundError();
    const versions = await manager.query<{ next_version: number }[]>(
      'SELECT COALESCE(MAX(version), 0) + 1 AS next_version FROM bot_procedure_versions WHERE workspace_id = $1 AND procedure_id = $2',
      [input.workspaceId, input.procedureId],
    );
    const version = versions[0]?.next_version;
    if (version === undefined) throw new Error('The next procedure version was not returned.');
    if (procedure.draft_version !== null) {
      await manager.query(
        `UPDATE bot_procedure_versions SET state = 'superseded'
          WHERE workspace_id = $1 AND procedure_id = $2 AND version = $3 AND state = 'draft'`,
        [input.workspaceId, input.procedureId, procedure.draft_version],
      );
    }
    await manager.query(
      `INSERT INTO bot_procedure_versions
         (workspace_id, bot_id, procedure_id, version, state, config, created_by)
       VALUES ($1, $2, $3, $4, 'draft', $5::jsonb, $6)`,
      [
        input.workspaceId,
        input.botId,
        input.procedureId,
        version,
        JSON.stringify(input.config),
        input.actorUserId,
      ],
    );
    const rows = queryRows<ProcedureRow>(
      await manager.query(
        'UPDATE bot_procedures SET name = $4, draft_version = $5, updated_at = now()\n' +
          'WHERE workspace_id = $1 AND bot_id = $2 AND id = $3 RETURNING *',
        [input.workspaceId, input.botId, input.procedureId, input.config.name, version],
      ),
    );
    const updated = rows[0];
    if (updated === undefined) throw new Error('The updated procedure was not returned.');
    return updated;
  }

  async publishDraft(
    manager: EntityManager,
    workspaceId: WorkspaceId,
    botId: string,
    procedureId: string,
    expectedDraftVersion?: number,
  ): Promise<{ procedure: ProcedureRow; version: ProcedureVersionRow }> {
    const procedure = await this.lockForUpdate(manager, workspaceId, procedureId);
    if (procedure === null) throw new ProcedureNotFoundError();
    if (procedure.bot_id !== botId || procedure.draft_version === null)
      throw new ProcedureNotFoundError();
    if (expectedDraftVersion !== undefined && procedure.draft_version !== expectedDraftVersion) {
      throw new ProcedureDraftConflictError();
    }
    const draft = await this.findVersion(
      workspaceId,
      procedureId,
      procedure.draft_version,
      manager,
    );
    if (draft?.state !== 'draft') throw new ProcedureDraftConflictError();
    await manager.query(
      `UPDATE bot_procedure_versions SET state = 'published'
        WHERE workspace_id = $1 AND procedure_id = $2 AND version = $3 AND state = 'draft'`,
      [workspaceId, procedureId, draft.version],
    );
    const rows = queryRows<ProcedureRow>(
      await manager.query(
        'UPDATE bot_procedures SET published_version = $4, draft_version = NULL, updated_at = now()\n' +
          'WHERE workspace_id = $1 AND bot_id = $2 AND id = $3 RETURNING *',
        [workspaceId, botId, procedureId, draft.version],
      ),
    );
    const updated = rows[0];
    if (updated === undefined) throw new Error('The published procedure was not returned.');
    return {
      procedure: updated,
      version: { ...draft, state: 'published' },
    };
  }

  async archive(workspaceId: WorkspaceId, botId: string, procedureId: string): Promise<boolean> {
    const rows = queryRows<{ id: string }>(
      await this.ds.query(
        `UPDATE bot_procedures SET enabled = false, archived_at = now(), updated_at = now()
          WHERE workspace_id = $1 AND bot_id = $2 AND id = $3 AND archived_at IS NULL
          RETURNING id`,
        [workspaceId, botId, procedureId],
      ),
    );
    return rows.length === 1;
  }

  async getControl(
    workspaceId: WorkspaceId,
    botId: string,
  ): Promise<{ enabled: boolean; updated_at: Date } | null> {
    const rows = await this.ds.query<{ enabled: boolean; updated_at: Date }[]>(
      'SELECT enabled, updated_at FROM bot_procedure_controls WHERE workspace_id = $1 AND bot_id = $2',
      [workspaceId, botId],
    );
    return rows[0] ?? null;
  }

  async setControl(
    workspaceId: WorkspaceId,
    botId: string,
    enabled: boolean,
  ): Promise<{ enabled: boolean; updated_at: Date }> {
    const rows = await this.ds.query<{ enabled: boolean; updated_at: Date }[]>(
      `INSERT INTO bot_procedure_controls (workspace_id, bot_id, enabled, updated_at)
       VALUES ($1, $2, $3, now())
       ON CONFLICT (workspace_id, bot_id) DO UPDATE SET enabled = EXCLUDED.enabled, updated_at = now()
       RETURNING enabled, updated_at`,
      [workspaceId, botId, enabled],
    );
    const control = rows[0];
    if (control === undefined) throw new Error('The bot procedure control was not returned.');
    return control;
  }

  async setEnabled(
    workspaceId: WorkspaceId,
    botId: string,
    procedureId: string,
    enabled: boolean,
  ): Promise<ProcedureRow | null> {
    const rows = queryRows<ProcedureRow>(
      await this.ds.query(
        `UPDATE bot_procedures SET enabled = $4, updated_at = now()
          WHERE workspace_id = $1 AND bot_id = $2 AND id = $3 AND archived_at IS NULL
            AND ($4 = false OR published_version IS NOT NULL)
          RETURNING *`,
        [workspaceId, botId, procedureId, enabled],
      ),
    );
    return rows[0] ?? null;
  }

  async listEnabledPublished(
    workspaceId: WorkspaceId,
    botId: string,
  ): Promise<ProcedureVersionRow[]> {
    return this.ds.query<ProcedureVersionRow[]>(
      `SELECT v.* FROM bot_procedures p
        JOIN bot_procedure_versions v
          ON v.workspace_id = p.workspace_id AND v.procedure_id = p.id
         AND v.version = p.published_version
       WHERE p.workspace_id = $1 AND p.bot_id = $2 AND p.enabled = true
         AND p.archived_at IS NULL AND v.state = 'published'
       ORDER BY p.updated_at DESC, p.id`,
      [workspaceId, botId],
    );
  }

  async listPublishedForBot(
    workspaceId: WorkspaceId,
    botId: string,
  ): Promise<ProcedureVersionRow[]> {
    return this.ds.query<ProcedureVersionRow[]>(
      `SELECT v.* FROM bot_procedures p
        JOIN bot_procedure_versions v
          ON v.workspace_id = p.workspace_id AND v.procedure_id = p.id
         AND v.version = p.published_version
       WHERE p.workspace_id = $1 AND p.bot_id = $2 AND p.published_version IS NOT NULL
         AND p.archived_at IS NULL AND v.state = 'published'
       ORDER BY p.updated_at DESC, p.id`,
      [workspaceId, botId],
    );
  }

  async pauseRunsForProcedure(
    workspaceId: WorkspaceId,
    procedureId: string,
    event: string,
  ): Promise<void> {
    await this.ds.transaction(async (manager) => {
      const rows = queryRows<ProcedureRunRow>(
        await manager.query(
          `UPDATE bot_procedure_runs
              SET status = 'paused', lease_expires_at = NULL, version = version + 1, updated_at = now()
            WHERE workspace_id = $1 AND procedure_id = $2
              AND status IN ('running', 'waiting_input', 'waiting_confirmation', 'waiting_approval', 'waiting_external')
            RETURNING *`,
          [workspaceId, procedureId],
        ),
      );
      for (const row of rows) {
        await this.recordEvent(workspaceId, row, event, null, row.current_step, {}, manager);
      }
    });
  }

  async pauseRunsForBot(workspaceId: WorkspaceId, botId: string): Promise<void> {
    await this.ds.transaction(async (manager) => {
      const rows = queryRows<ProcedureRunRow>(
        await manager.query(
          `UPDATE bot_procedure_runs
              SET status = 'paused', lease_expires_at = NULL, version = version + 1, updated_at = now()
            WHERE workspace_id = $1 AND bot_id = $2
              AND status IN ('running', 'waiting_input', 'waiting_confirmation', 'waiting_approval', 'waiting_external')
            RETURNING *`,
          [workspaceId, botId],
        ),
      );
      for (const row of rows) {
        await this.recordEvent(
          workspaceId,
          row,
          'bot_emergency_stop',
          null,
          row.current_step,
          {},
          manager,
        );
      }
    });
  }

  async findActiveRun(
    workspaceId: WorkspaceId,
    conversationId: string,
  ): Promise<ProcedureRunRow | null> {
    const rows = await this.ds.query<ProcedureRunRow[]>(
      `SELECT * FROM bot_procedure_runs
        WHERE workspace_id = $1 AND conversation_id = $2
          AND status IN ('running', 'waiting_input', 'waiting_confirmation', 'waiting_approval', 'waiting_external', 'paused')
        ORDER BY created_at DESC LIMIT 1`,
      [workspaceId, conversationId],
    );
    return rows[0] ?? null;
  }

  async findRun(workspaceId: WorkspaceId, runId: string): Promise<ProcedureRunRow | null> {
    const rows = await this.ds.query<ProcedureRunRow[]>(
      `SELECT r.*,
              COALESCE(p.email_enabled, false) AS follow_up_enabled
         FROM bot_procedure_runs r
         LEFT JOIN bot_procedure_followup_preferences p
           ON p.workspace_id = r.workspace_id AND p.contact_id = r.contact_id
        WHERE r.workspace_id = $1 AND r.id = $2`,
      [workspaceId, runId],
    );
    return rows[0] ?? null;
  }

  async listRunsForConversation(
    workspaceId: WorkspaceId,
    conversationId: string,
  ): Promise<ProcedureRunRow[]> {
    return this.ds.query<ProcedureRunRow[]>(
      `SELECT r.*,
              COALESCE(p.email_enabled, false) AS follow_up_enabled
         FROM bot_procedure_runs r
         LEFT JOIN bot_procedure_followup_preferences p
           ON p.workspace_id = r.workspace_id AND p.contact_id = r.contact_id
        WHERE r.workspace_id = $1 AND r.conversation_id = $2
        ORDER BY r.created_at DESC LIMIT 20`,
      [workspaceId, conversationId],
    );
  }

  /** Only an authenticated workspace integration can enqueue a matching external wait event. */
  async enqueueExternalEvent(input: {
    workspaceId: WorkspaceId;
    runId: string;
    eventId: string;
    eventType: string;
  }): Promise<void> {
    await this.ds.query(
      `INSERT INTO bot_procedure_external_events
         (workspace_id, run_id, event_id, event_type)
       SELECT $1, r.id, $3, $4
         FROM bot_procedure_runs r
        WHERE r.workspace_id = $1 AND r.id = $2
          AND r.status = 'waiting_external'
          AND r.external_wait_event_type = $4
       ON CONFLICT (workspace_id, run_id, event_id) DO NOTHING`,
      [input.workspaceId, input.runId, input.eventId, input.eventType],
    );
  }

  async claimPendingExternalEvents(limit: number): Promise<ProcedureExternalEventRow[]> {
    return this.ds.transaction(async (manager) => {
      return queryRows<ProcedureExternalEventRow>(
        await manager.query(
          `WITH due AS (
             SELECT id
               FROM bot_procedure_external_events
              WHERE status = 'pending'
                 OR (status = 'processing' AND locked_at < now() - interval '2 minutes')
              ORDER BY received_at, id
              LIMIT $1
              FOR UPDATE SKIP LOCKED
           )
           UPDATE bot_procedure_external_events e
              SET status = 'processing', attempts = attempts + 1, locked_at = now()
             FROM due
            WHERE e.id = due.id
           RETURNING e.*`,
          [limit],
        ),
      );
    });
  }

  /** Advances the waiting step once, and consumes the event in the same transaction. */
  async advanceExternalEvent(
    workspaceId: WorkspaceId,
    eventId: string,
  ): Promise<ProcedureRunRow | null> {
    return this.ds.transaction(async (manager) => {
      const events = queryRows<ProcedureExternalEventRow>(
        await manager.query(
          `SELECT * FROM bot_procedure_external_events
            WHERE workspace_id = $1 AND id = $2 AND status = 'processing'
            FOR UPDATE`,
          [workspaceId, eventId],
        ),
      );
      const event = events[0];
      if (event === undefined) return null;
      const runs = queryRows<ProcedureRunRow>(
        await manager.query(
          `SELECT * FROM bot_procedure_runs
            WHERE workspace_id = $1 AND id = $2
            FOR UPDATE`,
          [workspaceId, event.run_id],
        ),
      );
      const run = runs[0];
      if (
        run?.status !== 'waiting_external' ||
        run.external_wait_event_type !== event.event_type ||
        run.deadline.getTime() <= Date.now() ||
        (run.next_due_at?.getTime() ?? Number.POSITIVE_INFINITY) <= Date.now()
      ) {
        await manager.query(
          `UPDATE bot_procedure_external_events
              SET status = 'ignored', processed_at = now(), locked_at = NULL
            WHERE workspace_id = $1 AND id = $2`,
          [workspaceId, event.id],
        );
        return null;
      }
      const updatedRows = queryRows<ProcedureRunRow>(
        await manager.query(
          `UPDATE bot_procedure_runs
              SET current_step = current_step + 1, status = 'running',
                  external_wait_event_type = NULL, next_due_at = NULL,
                  retry_count = 0, lease_expires_at = now() + interval '2 minutes',
                  version = version + 1, updated_at = now()
            WHERE workspace_id = $1 AND id = $2 AND version = $3
            RETURNING *`,
          [workspaceId, run.id, run.version],
        ),
      );
      const updated = updatedRows[0];
      if (updated === undefined) return null;
      await this.recordEvent(
        workspaceId,
        updated,
        'external_event_received',
        null,
        updated.current_step,
        { eventType: event.event_type, eventId: event.event_id },
        manager,
      );
      await manager.query(
        `UPDATE bot_procedure_external_events
            SET status = 'processed', processed_at = now(), locked_at = NULL
          WHERE workspace_id = $1 AND id = $2`,
        [workspaceId, event.id],
      );
      return updated;
    });
  }

  async findContactIdentity(
    workspaceId: WorkspaceId,
    contactId: string,
  ): Promise<{ externalId: string | null; email: string | null }> {
    const rows = await this.ds.query<
      {
        external_id: string | null;
        identity_verified_email: string | null;
        identity_verified_at: Date | null;
      }[]
    >(
      `SELECT external_id, identity_verified_email, identity_verified_at
         FROM contacts WHERE workspace_id = $1 AND id = $2`,
      [workspaceId, contactId],
    );
    const contact = rows[0];
    if (contact === undefined || contact.identity_verified_at === null)
      return { externalId: null, email: null };
    return { externalId: contact.external_id, email: contact.identity_verified_email };
  }

  async claimStaleRunningRuns(limit: number): Promise<ProcedureRunRow[]> {
    return this.ds.transaction(async (manager) => {
      const rows = queryRows<ProcedureRunRow>(
        await manager.query(
          `SELECT r.*, e.event AS last_event
             FROM bot_procedure_runs r
             LEFT JOIN bot_procedure_run_events e
               ON e.workspace_id = r.workspace_id AND e.run_id = r.id
              AND e.run_version = r.version
            WHERE r.status = 'running' AND r.deadline > now()
              AND (lease_expires_at IS NULL OR lease_expires_at <= now())
            ORDER BY COALESCE(r.lease_expires_at, r.created_at), r.id
            LIMIT $1 FOR UPDATE OF r SKIP LOCKED`,
          [limit],
        ),
      );
      const claimed: ProcedureRunRow[] = [];
      for (const row of rows) {
        const agentRequestedResume =
          row.last_event === 'resumed' || row.last_event === 'external_wait_skipped_by_agent';
        if (!agentRequestedResume && (row.retry_count ?? 0) >= (row.retry_budget ?? 3)) {
          const finishedRows = queryRows<ProcedureRunRow>(
            await manager.query(
              `UPDATE bot_procedure_runs
                  SET status = 'handed_off', outcome = 'retry_budget_exhausted',
                      finished_at = now(), lease_expires_at = NULL,
                      external_wait_event_type = NULL, next_due_at = NULL,
                      follow_up_due_at = NULL, version = version + 1, updated_at = now()
                WHERE workspace_id = $1 AND id = $2 AND status = 'running'
                RETURNING *`,
              [row.workspace_id, row.id],
            ),
          );
          const finished = finishedRows[0];
          if (finished !== undefined) {
            await this.recordEvent(
              asWorkspaceId(row.workspace_id),
              finished,
              'retry_budget_exhausted',
              null,
              finished.current_step,
              {},
              manager,
            );
            await manager.query(
              `UPDATE conversations
                  SET status = 'needs_human', closed_at = NULL, handoff_reason = 'task_failure',
                      handoff_requested_at = COALESCE(handoff_requested_at, now()),
                      last_message_at = now(), workflow_version = workflow_version + 1
                WHERE workspace_id = $1 AND id = $2 AND status IN ('ai', 'closed')`,
              [row.workspace_id, finished.conversation_id],
            );
          }
          continue;
        }
        const updatedRows = queryRows<ProcedureRunRow>(
          await manager.query(
            `UPDATE bot_procedure_runs
              SET retry_count = CASE WHEN $3 THEN retry_count ELSE retry_count + 1 END,
                  lease_expires_at = now() + interval '2 minutes',
                  version = version + 1, updated_at = now()
            WHERE workspace_id = $1 AND id = $2
            RETURNING *`,
            [row.workspace_id, row.id, agentRequestedResume],
          ),
        );
        const updated = updatedRows[0];
        if (updated === undefined) continue;
        await this.recordEvent(
          asWorkspaceId(row.workspace_id),
          updated,
          agentRequestedResume ? 'worker_resume_requested_by_agent' : 'worker_retry_after_lease',
          null,
          updated.current_step,
          {},
          manager,
        );
        claimed.push(updated);
      }
      return claimed;
    });
  }

  async retryOrEscalateExternalEvent(event: ProcedureExternalEventRow): Promise<void> {
    await this.ds.transaction(async (manager) => {
      const events = queryRows<ProcedureExternalEventRow>(
        await manager.query(
          `SELECT * FROM bot_procedure_external_events
            WHERE workspace_id = $1 AND id = $2 AND status = 'processing'
            FOR UPDATE`,
          [event.workspace_id, event.id],
        ),
      );
      if (events[0] === undefined) return;
      const runs = queryRows<ProcedureRunRow>(
        await manager.query(
          `SELECT * FROM bot_procedure_runs
            WHERE workspace_id = $1 AND id = $2 FOR UPDATE`,
          [event.workspace_id, event.run_id],
        ),
      );
      const run = runs[0];
      if (run === undefined || events[0].attempts <= (run.retry_budget ?? 3)) {
        await manager.query(
          `UPDATE bot_procedure_external_events
              SET status = 'pending', locked_at = NULL
            WHERE workspace_id = $1 AND id = $2`,
          [event.workspace_id, event.id],
        );
        return;
      }
      await manager.query(
        `UPDATE bot_procedure_external_events
            SET status = 'ignored', processed_at = now(), locked_at = NULL
          WHERE workspace_id = $1 AND id = $2`,
        [event.workspace_id, event.id],
      );
      if (run.status !== 'waiting_external') return;
      const finishedRows = queryRows<ProcedureRunRow>(
        await manager.query(
          `UPDATE bot_procedure_runs
              SET status = 'handed_off', outcome = 'retry_budget_exhausted',
                  finished_at = now(), lease_expires_at = NULL,
                  external_wait_event_type = NULL, next_due_at = NULL,
                  follow_up_due_at = NULL, version = version + 1, updated_at = now()
            WHERE workspace_id = $1 AND id = $2 AND status = 'waiting_external'
            RETURNING *`,
          [event.workspace_id, event.run_id],
        ),
      );
      const finished = finishedRows[0];
      if (finished === undefined) return;
      await this.recordEvent(
        event.workspace_id,
        finished,
        'retry_budget_exhausted',
        null,
        finished.current_step,
        {},
        manager,
      );
      await manager.query(
        `UPDATE conversations
            SET status = 'needs_human', closed_at = NULL, handoff_reason = 'task_failure',
                handoff_requested_at = COALESCE(handoff_requested_at, now()),
                last_message_at = now(), workflow_version = workflow_version + 1
          WHERE workspace_id = $1 AND id = $2 AND status IN ('ai', 'closed')`,
        [event.workspace_id, finished.conversation_id],
      );
    });
  }

  async markConversationForHandoff(
    workspaceId: WorkspaceId,
    conversationId: string,
    at: Date,
  ): Promise<void> {
    await this.ds.query(
      `UPDATE conversations
          SET status = 'needs_human', closed_at = NULL, handoff_reason = 'task_failure',
              handoff_requested_at = COALESCE(handoff_requested_at, $3),
              last_message_at = $3, workflow_version = workflow_version + 1
        WHERE workspace_id = $1 AND id = $2 AND status IN ('ai', 'closed')`,
      [workspaceId, conversationId, at],
    );
  }

  async setFollowUpPreference(
    workspaceId: WorkspaceId,
    contactId: string,
    enabled: boolean,
  ): Promise<void> {
    await this.ds.transaction(async (manager) => {
      if (enabled) {
        const verified = queryRows<{ id: string }>(
          await manager.query(
            `SELECT id FROM contacts
              WHERE workspace_id = $1 AND id = $2
                AND identity_verified_at IS NOT NULL
                AND identity_verified_email IS NOT NULL`,
            [workspaceId, contactId],
          ),
        );
        if (verified.length === 0) throw new AppError('forbidden');
      }
      await manager.query(
        `INSERT INTO bot_procedure_followup_preferences
           (workspace_id, contact_id, email_enabled, updated_at)
         VALUES ($1, $2, $3, now())
         ON CONFLICT (workspace_id, contact_id)
         DO UPDATE SET email_enabled = EXCLUDED.email_enabled, updated_at = now()`,
        [workspaceId, contactId, enabled],
      );
      if (enabled) {
        await manager.query(
          `UPDATE bot_procedure_runs
              SET follow_up_due_at = COALESCE(follow_up_due_at, now() + interval '1 day')
            WHERE workspace_id = $1 AND contact_id = $2
              AND status IN ('waiting_external', 'waiting_approval')
              AND deadline > now() AND follow_up_count < 3`,
          [workspaceId, contactId],
        );
      } else {
        await manager.query(
          `UPDATE bot_procedure_runs SET follow_up_due_at = NULL
            WHERE workspace_id = $1 AND contact_id = $2`,
          [workspaceId, contactId],
        );
      }
    });
  }

  async enqueueDueFollowUps(
    enqueue: (
      item: {
        runId: string;
        workspaceId: WorkspaceId;
        conversationId: string;
        taskName: string;
        email: string;
        followUpNumber: number;
      },
      manager: EntityManager,
    ) => Promise<void>,
    limit = 50,
  ): Promise<number> {
    return this.ds.transaction(async (manager) => {
      const due = queryRows<{
        id: string;
        workspace_id: WorkspaceId;
        conversation_id: string;
        procedure_name: string;
        email: string;
        current_step: number;
        follow_up_count: number;
      }>(
        await manager.query(
          `SELECT r.id, r.workspace_id, r.conversation_id, r.current_step, r.follow_up_count,
                  COALESCE(v.config->>'name', 'support task') AS procedure_name,
                  c.identity_verified_email AS email
             FROM bot_procedure_runs r
             JOIN bot_procedure_followup_preferences p
               ON p.workspace_id = r.workspace_id AND p.contact_id = r.contact_id
              AND p.email_enabled = true
             JOIN contacts c
               ON c.workspace_id = r.workspace_id AND c.id = r.contact_id
              AND c.identity_verified_at IS NOT NULL
              AND c.identity_verified_email IS NOT NULL
             JOIN bot_procedure_versions v
               ON v.workspace_id = r.workspace_id AND v.procedure_id = r.procedure_id
              AND v.version = r.procedure_version
            WHERE r.follow_up_due_at <= now() AND r.deadline > now()
              AND r.status IN ('waiting_external', 'waiting_approval')
              AND r.follow_up_count < 3
            ORDER BY r.follow_up_due_at, r.id
            LIMIT $1 FOR UPDATE OF r SKIP LOCKED`,
          [limit],
        ),
      );
      for (const item of due) {
        const updatedRows = queryRows<{ version: number }>(
          await manager.query(
            `UPDATE bot_procedure_runs
                SET follow_up_count = follow_up_count + 1,
                    follow_up_due_at = CASE WHEN follow_up_count + 1 < 3
                      THEN now() + interval '1 day' ELSE NULL END,
                    version = version + 1, updated_at = now()
              WHERE workspace_id = $1 AND id = $2
              RETURNING version`,
            [item.workspace_id, item.id],
          ),
        );
        const version = updatedRows[0]?.version;
        if (version === undefined) continue;
        await this.recordEvent(
          item.workspace_id,
          { id: item.id, version },
          'follow_up_queued',
          null,
          item.current_step,
          { followUpNumber: item.follow_up_count + 1 },
          manager,
        );
        await enqueue(
          {
            runId: item.id,
            workspaceId: item.workspace_id,
            conversationId: item.conversation_id,
            taskName: item.procedure_name,
            email: item.email,
            followUpNumber: item.follow_up_count + 1,
          },
          manager,
        );
      }
      return due.length;
    });
  }

  async escalateExpiredRuns(now: Date, limit: number): Promise<number> {
    return this.ds.transaction(async (manager) => {
      const due = queryRows<ProcedureRunRow>(
        await manager.query(
          `SELECT * FROM bot_procedure_runs
            WHERE status IN (
              'running', 'waiting_input', 'waiting_confirmation', 'waiting_approval',
              'waiting_external', 'paused'
            ) AND (deadline <= $1 OR (status = 'waiting_external' AND next_due_at <= $1))
            ORDER BY COALESCE(next_due_at, deadline), id
            LIMIT $2 FOR UPDATE SKIP LOCKED`,
          [now, limit],
        ),
      );
      for (const run of due) {
        const reason =
          run.deadline.getTime() <= now.getTime() ? 'deadline_exceeded' : 'external_wait_timeout';
        const handoffReason = 'task_timeout';
        const updatedRows = queryRows<ProcedureRunRow>(
          await manager.query(
            `UPDATE bot_procedure_runs
                SET status = 'handed_off', outcome = $3, finished_at = now(),
                    lease_expires_at = NULL, external_wait_event_type = NULL,
                    next_due_at = NULL, follow_up_due_at = NULL,
                    version = version + 1, updated_at = now()
              WHERE workspace_id = $1 AND id = $2 AND status NOT IN ('completed', 'failed', 'cancelled', 'handed_off')
              RETURNING *`,
            [run.workspace_id, run.id, reason],
          ),
        );
        const updated = updatedRows[0];
        if (updated === undefined) continue;
        await this.recordEvent(
          asWorkspaceId(run.workspace_id),
          updated,
          'deadline_escalated',
          null,
          run.current_step,
          { reason },
          manager,
        );
        await manager.query(
          `UPDATE conversations
              SET status = 'needs_human', closed_at = NULL, handoff_reason = $4,
                  handoff_requested_at = COALESCE(handoff_requested_at, $3),
                  last_message_at = $3, workflow_version = workflow_version + 1
            WHERE workspace_id = $1 AND id = $2 AND status IN ('ai', 'closed')`,
          [run.workspace_id, run.conversation_id, now, handoffReason],
        );
      }
      return due.length;
    });
  }

  async createRun(input: {
    id: string;
    workspaceId: WorkspaceId;
    botId: string;
    procedureId: string;
    procedureVersion: number;
    conversationId: string;
    contactId: string;
    deadline: Date;
    variables: Sealed;
  }): Promise<ProcedureRunRow> {
    return this.ds.transaction(async (manager) => {
      const rows = await manager.query<ProcedureRunRow[]>(
        `INSERT INTO bot_procedure_runs
           (id, workspace_id, bot_id, procedure_id, procedure_version, conversation_id, contact_id,
            current_step, variables_ciphertext, variables_iv, variables_tag, variables_key_version,
            status, verification_status, deadline, version, lease_expires_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 0, $8, $9, $10, $11, 'running', 'not_started',
                 $12, 1, now() + interval '2 minutes')
         RETURNING *`,
        [
          input.id,
          input.workspaceId,
          input.botId,
          input.procedureId,
          input.procedureVersion,
          input.conversationId,
          input.contactId,
          input.variables.ciphertext,
          input.variables.iv,
          input.variables.tag,
          input.variables.keyVersion,
          input.deadline,
        ],
      );
      const row = rows[0];
      if (row === undefined) throw new Error('The procedure run insert did not return a row.');
      await this.recordEvent(
        input.workspaceId,
        row,
        'started',
        null,
        null,
        { procedureId: input.procedureId, procedureVersion: input.procedureVersion },
        manager,
      );
      return row;
    });
  }

  async transitionRun(input: ProcedureTransition): Promise<ProcedureRunRow | null> {
    return this.ds.transaction(async (manager) => {
      const rows = queryRows<ProcedureRunRow>(
        await manager.query(
          `UPDATE bot_procedure_runs
              SET current_step = $4, variables_ciphertext = $5, variables_iv = $6,
                  variables_tag = $7, variables_key_version = $8, status = $9,
                  verification_status = $10, pending_action_run_id = $11,
                  outcome = $12, lease_expires_at = $13,
                  external_wait_event_type = $14, next_due_at = $15,
                  retry_count = $16, retry_budget = $17,
                  follow_up_due_at = CASE
                    WHEN $9 IN ('completed', 'failed', 'cancelled', 'handed_off') THEN NULL
                    WHEN $9 IN ('waiting_external', 'waiting_approval')
                     AND EXISTS (
                       SELECT 1 FROM bot_procedure_followup_preferences p
                        WHERE p.workspace_id = bot_procedure_runs.workspace_id
                          AND p.contact_id = bot_procedure_runs.contact_id
                          AND p.email_enabled = true
                     ) THEN COALESCE(follow_up_due_at, now() + interval '1 day')
                    ELSE follow_up_due_at
                  END,
                  finished_at = CASE WHEN $9 IN ('completed', 'failed', 'cancelled', 'handed_off')
                                     THEN coalesce(finished_at, now()) ELSE finished_at END,
                  version = version + 1, updated_at = now()
            WHERE workspace_id = $1 AND id = $2 AND version = $3
            RETURNING *`,
          [
            input.workspaceId,
            input.runId,
            input.expectedVersion,
            input.currentStep,
            input.variables.ciphertext,
            input.variables.iv,
            input.variables.tag,
            input.variables.keyVersion,
            input.status,
            input.verificationStatus,
            input.pendingActionRunId,
            input.outcome,
            input.leaseExpiresAt,
            input.externalWaitEventType ?? null,
            input.nextDueAt ?? null,
            input.retryCount ?? 0,
            input.retryBudget ?? 3,
          ],
        ),
      );
      const row = rows[0];
      if (row === undefined) return null;
      await this.recordEvent(
        input.workspaceId,
        row,
        input.event,
        input.actorUserId ?? null,
        row.current_step,
        input.metadata ?? {},
        manager,
      );
      return row;
    });
  }

  async recordEvent(
    workspaceId: WorkspaceId,
    run: Pick<ProcedureRunRow, 'id' | 'version'>,
    event: string,
    actorUserId: string | null,
    stepIndex: number | null,
    metadata: Record<string, unknown>,
    manager?: EntityManager,
  ): Promise<void> {
    await (manager ?? this.ds).query(
      `INSERT INTO bot_procedure_run_events
         (workspace_id, run_id, run_version, event, step_index, actor_user_id, metadata)
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)`,
      [workspaceId, run.id, run.version, event, stepIndex, actorUserId, JSON.stringify(metadata)],
    );
  }
}
