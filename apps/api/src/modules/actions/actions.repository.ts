// SPDX-License-Identifier: AGPL-3.0-only
import { Injectable } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { DataSource } from 'typeorm';

import type { Sealed } from '../../common/crypto';
import { AppError } from '../../common/errors';
import type { WorkspaceId } from '../../db/ids';

export interface BotActionRow {
  id: string;
  workspace_id: string;
  bot_id: string;
  name: string;
  definition: Record<string, unknown>;
  version: number;
  enabled: boolean;
  tested_definition_hash: string | null;
  tested_at: Date | null;
  archived_at?: Date | null;
  created_at: Date;
  updated_at: Date;
}

export interface ActionRunRow {
  id: string;
  workspace_id: string;
  bot_id: string;
  action_id: string;
  action_version: number;
  conversation_id: string | null;
  contact_id: string;
  idempotency_key: string;
  request_hash: string;
  status: string;
  created_at: Date;
  updated_at: Date;
  payload_ciphertext: Buffer;
  payload_iv: Buffer;
  payload_tag: Buffer;
  payload_key_version: number;
  confirmation_expires_at: Date | null;
  approval_expires_at: Date | null;
}

export interface ActionReceiptRow {
  id: string;
  action_id: string;
  action_version: number;
  status: 'verified' | 'unknown' | 'failed';
  idempotency_key: string;
  evidence_source: 'readback';
  upstream_status: number | null;
  verified_at: Date | null;
  result: Record<string, string | number | boolean>;
  created_at: Date;
}

export interface ActionAuthSecret extends Sealed {
  headerName: string;
}

/** TypeORM returns UPDATE ... RETURNING as [rows, rowCount] on PostgreSQL. */
function queryRows<Row>(value: unknown): Row[] {
  if (!Array.isArray(value)) return [];
  if (value.length === 2 && Array.isArray(value[0])) return value[0] as Row[];
  return value as Row[];
}

@Injectable()
export class ActionsRepository {
  constructor(private readonly ds: DataSource) {}

  transaction<T>(work: (manager: EntityManager) => Promise<T>): Promise<T> {
    return this.ds.transaction(work);
  }

  listForBot(workspaceId: WorkspaceId, botId: string): Promise<BotActionRow[]> {
    return this.ds.query<BotActionRow[]>(
      'SELECT * FROM bot_actions WHERE workspace_id = $1 AND bot_id = $2 AND archived_at IS NULL ORDER BY created_at',
      [workspaceId, botId],
    );
  }

  async findById(
    workspaceId: WorkspaceId,
    botId: string,
    actionId: string,
    manager?: EntityManager,
  ): Promise<BotActionRow | null> {
    const rows = await (manager ?? this.ds).query<BotActionRow[]>(
      'SELECT * FROM bot_actions WHERE workspace_id = $1 AND bot_id = $2 AND id = $3',
      [workspaceId, botId, actionId],
    );
    return rows[0] ?? null;
  }

  async findByIdempotencyKey(
    workspaceId: WorkspaceId,
    actionId: string,
    idempotencyKey: string,
  ): Promise<ActionRunRow | null> {
    const rows = await this.ds.query<ActionRunRow[]>(
      'SELECT * FROM bot_action_runs WHERE workspace_id = $1 AND action_id = $2 AND idempotency_key = $3',
      [workspaceId, actionId, idempotencyKey],
    );
    return rows[0] ?? null;
  }

  async findRun(workspaceId: WorkspaceId, runId: string): Promise<ActionRunRow | null> {
    const rows = await this.ds.query<ActionRunRow[]>(
      'SELECT * FROM bot_action_runs WHERE workspace_id = $1 AND id = $2',
      [workspaceId, runId],
    );
    return rows[0] ?? null;
  }

  async findRunForBot(
    workspaceId: WorkspaceId,
    botId: string,
    runId: string,
  ): Promise<ActionRunRow | null> {
    const rows = await this.ds.query<ActionRunRow[]>(
      'SELECT * FROM bot_action_runs WHERE workspace_id = $1 AND bot_id = $2 AND id = $3',
      [workspaceId, botId, runId],
    );
    return rows[0] ?? null;
  }

  async conversationMatches(
    workspaceId: WorkspaceId,
    botId: string,
    contactId: string,
    conversationId: string,
  ): Promise<boolean> {
    const rows = await this.ds.query<{ id: string }[]>(
      'SELECT id FROM conversations WHERE workspace_id = $1 AND bot_id = $2\n' +
        'AND contact_id = $3 AND id = $4',
      [workspaceId, botId, contactId, conversationId],
    );
    return rows.length === 1;
  }

  async findReceipt(workspaceId: WorkspaceId, runId: string): Promise<ActionReceiptRow | null> {
    const rows = await this.ds.query<ActionReceiptRow[]>(
      'SELECT id, action_id, action_version, status, idempotency_key, evidence_source,\n' +
        'upstream_status, verified_at, result, created_at FROM bot_action_receipts\n' +
        'WHERE workspace_id = $1 AND run_id = $2',
      [workspaceId, runId],
    );
    return rows[0] ?? null;
  }

  async findVersion(
    workspaceId: WorkspaceId,
    actionId: string,
    version: number,
  ): Promise<{ definition: Record<string, unknown> } | null> {
    const rows = await this.ds.query<{ definition: Record<string, unknown> }[]>(
      'SELECT definition FROM bot_action_versions WHERE workspace_id = $1 AND action_id = $2 AND version = $3',
      [workspaceId, actionId, version],
    );
    return rows[0] ?? null;
  }

  async getControl(
    workspaceId: WorkspaceId,
  ): Promise<{ enabled: boolean; updated_at: Date } | null> {
    const rows = await this.ds.query<{ enabled: boolean; updated_at: Date }[]>(
      'SELECT enabled, updated_at FROM workspace_action_controls WHERE workspace_id = $1',
      [workspaceId],
    );
    return rows[0] ?? null;
  }

  async setControl(
    workspaceId: WorkspaceId,
    enabled: boolean,
  ): Promise<{ enabled: boolean; updated_at: Date }> {
    const rows = queryRows<{ enabled: boolean; updated_at: Date }>(
      await this.ds.query(
        'INSERT INTO workspace_action_controls (workspace_id, enabled, updated_at) VALUES ($1, $2, now())\n' +
          'ON CONFLICT (workspace_id) DO UPDATE SET enabled = EXCLUDED.enabled, updated_at = now()\n' +
          'RETURNING enabled, updated_at',
        [workspaceId, enabled],
      ),
    );
    const row = rows[0];
    if (row === undefined) throw new Error('workspace action control upsert returned no row');
    return row;
  }

  async insertAction(
    manager: EntityManager,
    values: {
      id: string;
      workspaceId: WorkspaceId;
      botId: string;
      name: string;
      definition: Record<string, unknown>;
      version: number;
      enabled: boolean;
    },
  ): Promise<BotActionRow> {
    const rows = queryRows<BotActionRow>(
      await manager.query(
        'INSERT INTO bot_actions (id, workspace_id, bot_id, name, definition, version, enabled)\n' +
          'VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7) RETURNING *',
        [
          values.id,
          values.workspaceId,
          values.botId,
          values.name,
          JSON.stringify(values.definition),
          values.version,
          values.enabled,
        ],
      ),
    );
    const row = rows[0];
    if (row === undefined) throw new Error('bot action insert returned no row');
    return row;
  }

  async insertVersion(
    manager: EntityManager,
    values: {
      id: string;
      workspaceId: WorkspaceId;
      botId: string;
      actionId: string;
      version: number;
      definition: Record<string, unknown>;
    },
  ): Promise<void> {
    await manager.query(
      'INSERT INTO bot_action_versions (id, workspace_id, bot_id, action_id, version, definition)\n' +
        'VALUES ($1, $2, $3, $4, $5, $6::jsonb)',
      [
        values.id,
        values.workspaceId,
        values.botId,
        values.actionId,
        values.version,
        JSON.stringify(values.definition),
      ],
    );
  }

  async insertAuthSecret(
    manager: EntityManager,
    values: {
      workspaceId: WorkspaceId;
      actionId: string;
      version: number;
      headerName: string;
      sealed: Sealed;
    },
  ): Promise<void> {
    await manager.query(
      'INSERT INTO bot_action_auth_secrets\n' +
        '(workspace_id, action_id, version, header_name, ciphertext, iv, tag, key_version)\n' +
        'VALUES ($1, $2, $3, $4, $5, $6, $7, $8)',
      [
        values.workspaceId,
        values.actionId,
        values.version,
        values.headerName,
        values.sealed.ciphertext,
        values.sealed.iv,
        values.sealed.tag,
        values.sealed.keyVersion,
      ],
    );
  }

  async getAuthSecret(
    workspaceId: WorkspaceId,
    actionId: string,
    version: number,
    manager?: EntityManager,
  ): Promise<ActionAuthSecret | null> {
    const rows = await (manager ?? this.ds).query<
      {
        header_name: string;
        ciphertext: Buffer;
        iv: Buffer;
        tag: Buffer;
        key_version: number;
      }[]
    >(
      'SELECT header_name, ciphertext, iv, tag, key_version FROM bot_action_auth_secrets\n' +
        'WHERE workspace_id = $1 AND action_id = $2 AND version = $3',
      [workspaceId, actionId, version],
    );
    const row = rows[0];
    return row === undefined
      ? null
      : {
          headerName: row.header_name,
          ciphertext: row.ciphertext,
          iv: row.iv,
          tag: row.tag,
          keyVersion: row.key_version,
        };
  }

  async createRun(
    workspaceId: WorkspaceId,
    values: {
      id: string;
      botId: string;
      actionId: string;
      actionVersion: number;
      conversationId: string | null;
      contactId: string;
      idempotencyKey: string;
      requestHash: string;
      payload: Sealed;
      status: string;
      callsPerHour: number;
      requiresConfirmation: boolean;
      requiresApproval: boolean;
      procedureRunId?: string | null;
    },
  ): Promise<{ row: ActionRunRow; inserted: boolean }> {
    return this.ds.transaction(async (manager) => {
      await manager.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
        String(workspaceId) + ':' + values.actionId,
      ]);
      const prior = await manager.query<ActionRunRow[]>(
        'SELECT * FROM bot_action_runs WHERE workspace_id = $1 AND action_id = $2 AND idempotency_key = $3',
        [workspaceId, values.actionId, values.idempotencyKey],
      );
      if (prior[0] !== undefined) return { row: prior[0], inserted: false };
      const countRows = await manager.query<{ count: string }[]>(
        'SELECT count(*)::text AS count FROM bot_action_runs\n' +
          'WHERE workspace_id = $1 AND action_id = $2 AND contact_id = $3\n' +
          "AND created_at >= now() - interval '1 hour'",
        [workspaceId, values.actionId, values.contactId],
      );
      if (Number(countRows[0]?.count ?? '0') >= values.callsPerHour) {
        throw new AppError('rate_limited');
      }
      const rows = queryRows<ActionRunRow>(
        await manager.query(
          'INSERT INTO bot_action_runs\n' +
            '(id, workspace_id, bot_id, action_id, action_version, conversation_id, contact_id, procedure_run_id,\n' +
            ' idempotency_key, request_hash, payload_ciphertext, payload_iv, payload_tag,\n' +
            ' payload_key_version, status, confirmation_expires_at, approval_expires_at)\n' +
            'VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15,\n' +
            " CASE WHEN $16 THEN now() + interval '10 minutes' ELSE NULL END,\n" +
            " CASE WHEN $17 THEN now() + interval '30 minutes' ELSE NULL END)\n" +
            'RETURNING *',
          [
            values.id,
            workspaceId,
            values.botId,
            values.actionId,
            values.actionVersion,
            values.conversationId,
            values.contactId,
            values.procedureRunId ?? null,
            values.idempotencyKey,
            values.requestHash,
            values.payload.ciphertext,
            values.payload.iv,
            values.payload.tag,
            values.payload.keyVersion,
            values.status,
            values.requiresConfirmation,
            values.requiresApproval,
          ],
        ),
      );
      const row = rows[0];
      if (row === undefined) throw new Error('bot action run insert returned no row');
      return { row, inserted: true };
    });
  }

  async confirmRun(workspaceId: WorkspaceId, runId: string, nextStatus: string): Promise<boolean> {
    const rows = queryRows<{ id: string }>(
      await this.ds.query(
        'UPDATE bot_action_runs SET status = $3, confirmed_at = now(), updated_at = now()\n' +
          "WHERE workspace_id = $1 AND id = $2 AND status = 'pending_confirmation'\n" +
          'AND confirmation_expires_at > now() RETURNING id',
        [workspaceId, runId, nextStatus],
      ),
    );
    return rows.length === 1;
  }

  async approveRun(
    workspaceId: WorkspaceId,
    runId: string,
    actor: string,
    approve: boolean,
  ): Promise<boolean> {
    const rows = queryRows<{ id: string }>(
      await this.ds.query(
        'UPDATE bot_action_runs SET status = $4, approved_at = CASE WHEN $3 THEN now() ELSE approved_at END,\n' +
          'approved_by = CASE WHEN $3 THEN $5::uuid ELSE approved_by END, updated_at = now(),\n' +
          'finished_at = CASE WHEN $3 THEN finished_at ELSE now() END\n' +
          "WHERE workspace_id = $1 AND id = $2 AND status = 'pending_approval'\n" +
          'AND approval_expires_at > now() RETURNING id',
        [workspaceId, runId, approve, approve ? 'ready' : 'rejected', actor],
      ),
    );
    return rows.length === 1;
  }

  async claimRun(workspaceId: WorkspaceId, runId: string): Promise<ActionRunRow | null> {
    const rows = queryRows<ActionRunRow>(
      await this.ds.query(
        "UPDATE bot_action_runs SET status = 'running', started_at = now(), updated_at = now()\n" +
          "WHERE workspace_id = $1 AND id = $2 AND status = 'ready' RETURNING *",
        [workspaceId, runId],
      ),
    );
    return rows[0] ?? null;
  }

  async cancelRun(workspaceId: WorkspaceId, runId: string, from: string[]): Promise<boolean> {
    const rows = queryRows<{ id: string }>(
      await this.ds.query(
        "UPDATE bot_action_runs SET status = 'cancelled', finished_at = now(), updated_at = now()\n" +
          'WHERE workspace_id = $1 AND id = $2 AND status = ANY($3::text[]) RETURNING id',
        [workspaceId, runId, from],
      ),
    );
    return rows.length === 1;
  }

  async failBeforeWrite(workspaceId: WorkspaceId, runId: string): Promise<boolean> {
    const rows = queryRows<{ id: string }>(
      await this.ds.query(
        "UPDATE bot_action_runs SET status = 'failed', finished_at = now(), updated_at = now()\n" +
          "WHERE workspace_id = $1 AND id = $2 AND status = 'running' RETURNING id",
        [workspaceId, runId],
      ),
    );
    return rows.length === 1;
  }

  async finishRunWithReceipt(
    workspaceId: WorkspaceId,
    run: ActionRunRow,
    receipt: {
      id: string;
      status: 'verified' | 'unknown' | 'failed';
      upstreamStatus: number | null;
      result: Record<string, string | number | boolean>;
    },
  ): Promise<void> {
    await this.ds.transaction(async (manager) => {
      const updated = queryRows<{ id: string }>(
        await manager.query(
          'UPDATE bot_action_runs SET status = $3, finished_at = now(), updated_at = now()\n' +
            "WHERE workspace_id = $1 AND id = $2 AND status = 'running' RETURNING id",
          [workspaceId, run.id, receipt.status],
        ),
      );
      if (updated.length !== 1) throw new Error('action run left running state before receipt');
      await manager.query(
        'INSERT INTO bot_action_receipts\n' +
          '(id, workspace_id, run_id, action_id, action_version, status, idempotency_key,\n' +
          ' evidence_source, upstream_status, verified_at, result)\n' +
          "VALUES ($1, $2, $3, $4, $5, $6, $7, 'readback', $8,\n" +
          " CASE WHEN $6 = 'verified' THEN now() ELSE NULL END, $9::jsonb)",
        [
          receipt.id,
          workspaceId,
          run.id,
          run.action_id,
          run.action_version,
          receipt.status,
          run.idempotency_key,
          receipt.upstreamStatus,
          JSON.stringify(receipt.result),
        ],
      );
    });
  }

  async setTested(
    workspaceId: WorkspaceId,
    botId: string,
    actionId: string,
    definitionHash: string,
  ): Promise<void> {
    await this.ds.query(
      'UPDATE bot_actions SET tested_definition_hash = $4, tested_at = now(), updated_at = now()\n' +
        'WHERE workspace_id = $1 AND bot_id = $2 AND id = $3',
      [workspaceId, botId, actionId, definitionHash],
    );
  }
}
