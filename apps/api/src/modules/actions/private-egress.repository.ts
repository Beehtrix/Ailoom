// SPDX-License-Identifier: AGPL-3.0-only
import { Injectable } from '@nestjs/common';
import { DataSource, type EntityManager } from 'typeorm';

import type { Sealed } from '../../common/crypto';

export interface PrivateEgressAgentRow {
  id: string;
  workspace_id: string;
  name: string;
  token_suffix: string;
  revoked_at: Date | null;
  last_seen_at: Date | null;
  created_at: Date;
}

export interface PrivateEgressConnectionRow {
  id: string;
  workspace_id: string;
  agent_id: string;
  agent_name: string;
  agent_revoked_at: Date | null;
  agent_last_seen_at: Date | null;
  name: string;
  origin: string;
  enabled: boolean;
  created_at: Date;
  updated_at: Date;
}

export interface PrivateEgressRequestRow extends Sealed {
  id: string;
  agent_id: string;
  action_id: string;
  action_version: number;
}

function queryRows<Row>(value: unknown): Row[] {
  if (!Array.isArray(value)) return [];
  if (value.length === 2 && Array.isArray(value[0])) return value[0] as Row[];
  return value as Row[];
}

@Injectable()
export class PrivateEgressRepository {
  constructor(private readonly ds: DataSource) {}

  async createAgent(input: {
    id: string;
    workspaceId: string;
    name: string;
    tokenHash: string;
    tokenSuffix: string;
  }): Promise<void> {
    await this.ds.query(
      `INSERT INTO private_egress_agents (id, workspace_id, name, token_hash, token_suffix)
       VALUES ($1, $2, $3, $4, $5)`,
      [input.id, input.workspaceId, input.name, input.tokenHash, input.tokenSuffix],
    );
  }

  async rotateAgentToken(
    workspaceId: string,
    agentId: string,
    tokenHash: string,
    tokenSuffix: string,
  ): Promise<boolean> {
    const result: unknown = await this.ds.query(
      `UPDATE private_egress_agents SET token_hash = $3, token_suffix = $4
        WHERE workspace_id = $1 AND id = $2 AND revoked_at IS NULL RETURNING id`,
      [workspaceId, agentId, tokenHash, tokenSuffix],
    );
    return queryRows<{ id: string }>(result).length === 1;
  }

  async revokeAgent(workspaceId: string, agentId: string): Promise<boolean> {
    return this.ds.transaction(async (manager) => {
      const result: unknown = await manager.query(
        `UPDATE private_egress_agents SET revoked_at = COALESCE(revoked_at, now())
          WHERE workspace_id = $1 AND id = $2 RETURNING id`,
        [workspaceId, agentId],
      );
      if (queryRows<{ id: string }>(result).length === 0) return false;
      await manager.query(
        `UPDATE private_egress_connections SET enabled = false, updated_at = now()
          WHERE workspace_id = $1 AND agent_id = $2`,
        [workspaceId, agentId],
      );
      await manager.query(
        `UPDATE private_egress_requests SET status = 'failed', error_code = 'agent_revoked',
                completed_at = now()
          WHERE workspace_id = $1 AND agent_id = $2 AND status IN ('pending', 'claimed')`,
        [workspaceId, agentId],
      );
      return true;
    });
  }

  listAgents(workspaceId: string): Promise<PrivateEgressAgentRow[]> {
    return this.ds.query<PrivateEgressAgentRow[]>(
      `SELECT id, workspace_id, name, token_suffix, revoked_at, last_seen_at, created_at
         FROM private_egress_agents WHERE workspace_id = $1 ORDER BY created_at`,
      [workspaceId],
    );
  }

  async createConnection(input: {
    id: string;
    workspaceId: string;
    agentId: string;
    name: string;
    origin: string;
  }): Promise<PrivateEgressConnectionRow | null> {
    const result: unknown = await this.ds.query(
      `INSERT INTO private_egress_connections (id, workspace_id, agent_id, name, origin)
       SELECT $1, $2, a.id, $4, $5 FROM private_egress_agents a
        WHERE a.workspace_id = $2 AND a.id = $3 AND a.revoked_at IS NULL
       RETURNING id, workspace_id, agent_id, name, origin, enabled, created_at, updated_at`,
      [input.id, input.workspaceId, input.agentId, input.name, input.origin],
    );
    if (queryRows<{ id: string }>(result).length === 0) return null;
    return this.connection(input.workspaceId, input.id);
  }

  async listConnections(workspaceId: string): Promise<PrivateEgressConnectionRow[]> {
    return this.ds.query<PrivateEgressConnectionRow[]>(
      `SELECT c.id, c.workspace_id, c.agent_id, a.name AS agent_name, a.revoked_at AS agent_revoked_at,
              a.last_seen_at AS agent_last_seen_at,
              c.name, c.origin, c.enabled, c.created_at, c.updated_at
         FROM private_egress_connections c
         JOIN private_egress_agents a ON a.id = c.agent_id AND a.workspace_id = c.workspace_id
        WHERE c.workspace_id = $1 ORDER BY c.created_at`,
      [workspaceId],
    );
  }

  async setConnectionEnabled(
    workspaceId: string,
    connectionId: string,
    enabled: boolean,
  ): Promise<boolean> {
    return this.ds.transaction(async (manager) => {
      const result: unknown = await manager.query(
        `UPDATE private_egress_connections c SET enabled = $3, updated_at = now()
          FROM private_egress_agents a
         WHERE c.workspace_id = $1 AND c.id = $2 AND a.id = c.agent_id
           AND a.workspace_id = c.workspace_id AND a.revoked_at IS NULL
         RETURNING c.id`,
        [workspaceId, connectionId, enabled],
      );
      if (queryRows<{ id: string }>(result).length !== 1) return false;
      if (!enabled) {
        await manager.query(
          `UPDATE private_egress_requests SET status = 'failed', error_code = 'connection_disabled',
                  completed_at = now()
            WHERE workspace_id = $1 AND connection_id = $2 AND status IN ('pending', 'claimed')`,
          [workspaceId, connectionId],
        );
      }
      return true;
    });
  }

  async connection(workspaceId: string, connectionId: string) {
    const rows = await this.ds.query<PrivateEgressConnectionRow[]>(
      `SELECT c.id, c.workspace_id, c.agent_id, a.name AS agent_name, a.revoked_at AS agent_revoked_at,
              a.last_seen_at AS agent_last_seen_at,
              c.name, c.origin, c.enabled, c.created_at, c.updated_at
         FROM private_egress_connections c
         JOIN private_egress_agents a ON a.id = c.agent_id AND a.workspace_id = c.workspace_id
        WHERE c.workspace_id = $1 AND c.id = $2`,
      [workspaceId, connectionId],
    );
    return rows[0] ?? null;
  }

  async agentForToken(tokenHash: string) {
    const rows = await this.ds.query<
      {
        id: string;
        workspace_id: string;
        revoked_at: Date | null;
      }[]
    >('SELECT id, workspace_id, revoked_at FROM private_egress_agents WHERE token_hash = $1', [
      tokenHash,
    ]);
    return rows[0] ?? null;
  }

  async createRequest(input: {
    id: string;
    workspaceId: string;
    agentId: string;
    connectionId: string;
    actionId: string;
    actionVersion: number;
    isWrite: boolean;
    sealed: Sealed;
    timeoutMs: number;
  }): Promise<boolean> {
    const result: unknown = await this.ds.query(
      `INSERT INTO private_egress_requests
         (id, workspace_id, agent_id, connection_id, action_id, action_version, is_write,
          request_ciphertext, request_iv, request_tag, request_key_version, status, expires_at)
       SELECT $1, c.workspace_id, c.agent_id, c.id, $5, $6, $7, $8, $9, $10, $11,
              'pending', now() + ($12::integer * interval '1 millisecond')
         FROM private_egress_connections c
         JOIN private_egress_agents a ON a.id = c.agent_id AND a.workspace_id = c.workspace_id
        WHERE c.workspace_id = $2 AND c.id = $4 AND c.agent_id = $3
          AND c.enabled AND a.revoked_at IS NULL
       RETURNING id`,
      [
        input.id,
        input.workspaceId,
        input.agentId,
        input.connectionId,
        input.actionId,
        input.actionVersion,
        input.isWrite,
        input.sealed.ciphertext,
        input.sealed.iv,
        input.sealed.tag,
        input.sealed.keyVersion,
        input.timeoutMs + 5_000,
      ],
    );
    return queryRows<{ id: string }>(result).length === 1;
  }

  async claimRequest(
    agentId: string,
  ): Promise<(PrivateEgressRequestRow & { workspace_id: string; connection_id: string }) | null> {
    return this.ds.transaction(async (manager) => {
      const rows = await manager.query<
        (PrivateEgressRequestRow & { workspace_id: string; connection_id: string })[]
      >(
        `SELECT r.id, r.workspace_id, r.connection_id, r.agent_id, r.action_id, r.action_version,
                r.request_ciphertext AS ciphertext, r.request_iv AS iv,
                r.request_tag AS tag, r.request_key_version AS "keyVersion"
           FROM private_egress_requests r
           JOIN private_egress_agents a ON a.id = r.agent_id AND a.workspace_id = r.workspace_id
           JOIN private_egress_connections c ON c.id = r.connection_id
                AND c.workspace_id = r.workspace_id AND c.agent_id = a.id
          WHERE r.agent_id = $1 AND a.revoked_at IS NULL AND c.enabled AND r.expires_at > now()
            AND (r.status = 'pending' OR
                 (r.status = 'claimed' AND r.lease_expires_at <= now() AND NOT r.is_write))
          ORDER BY r.created_at FOR UPDATE OF r SKIP LOCKED LIMIT 1`,
        [agentId],
      );
      const request = rows[0];
      if (request === undefined) return null;
      await manager.query(
        `UPDATE private_egress_requests SET status = 'claimed',
                lease_expires_at = now() + interval '30 seconds'
          WHERE id = $1`,
        [request.id],
      );
      await manager.query('UPDATE private_egress_agents SET last_seen_at = now() WHERE id = $1', [
        agentId,
      ]);
      return request;
    });
  }

  async completeRequest(
    agentId: string,
    requestId: string,
    sealed: Sealed | null,
    errorCode: string | null,
  ): Promise<boolean> {
    const result: unknown = await this.ds.query(
      `UPDATE private_egress_requests SET
          status = CASE WHEN $3::text IS NULL THEN 'complete' ELSE 'failed' END,
          response_ciphertext = $4, response_iv = $5, response_tag = $6,
          response_key_version = $7, error_code = $3, completed_at = now()
        WHERE id = $1 AND agent_id = $2 AND status = 'claimed'
          AND expires_at > now() AND lease_expires_at > now()
          AND EXISTS (SELECT 1 FROM private_egress_agents a
                       WHERE a.id = $2 AND a.revoked_at IS NULL)
        RETURNING id`,
      [
        requestId,
        agentId,
        errorCode,
        sealed?.ciphertext ?? null,
        sealed?.iv ?? null,
        sealed?.tag ?? null,
        sealed?.keyVersion ?? null,
      ],
    );
    return queryRows<{ id: string }>(result).length === 1;
  }

  async requestResult(workspaceId: string, requestId: string) {
    const rows = await this.ds.query<
      {
        status: string;
        response_ciphertext: Buffer | null;
        response_iv: Buffer | null;
        response_tag: Buffer | null;
        response_key_version: number | null;
        error_code: string | null;
      }[]
    >(
      `SELECT status, response_ciphertext, response_iv, response_tag,
              response_key_version, error_code
         FROM private_egress_requests WHERE workspace_id = $1 AND id = $2`,
      [workspaceId, requestId],
    );
    return rows[0] ?? null;
  }

  async expireRequest(workspaceId: string, requestId: string): Promise<void> {
    await this.ds.query(
      `UPDATE private_egress_requests SET status = 'expired', completed_at = now()
        WHERE workspace_id = $1 AND id = $2 AND status IN ('pending', 'claimed')`,
      [workspaceId, requestId],
    );
  }

  async touchAgent(manager: EntityManager, agentId: string): Promise<void> {
    await manager.query('UPDATE private_egress_agents SET last_seen_at = now() WHERE id = $1', [
      agentId,
    ]);
  }

  async agentCredentials(agentId: string) {
    const rows = await this.ds.query<
      {
        id: string;
        workspace_id: string;
        token_hash: string;
        revoked_at: Date | null;
      }[]
    >('SELECT id, workspace_id, token_hash, revoked_at FROM private_egress_agents WHERE id = $1', [
      agentId,
    ]);
    return rows[0] ?? null;
  }

  async heartbeatAgent(agentId: string): Promise<void> {
    await this.ds.query(
      'UPDATE private_egress_agents SET last_seen_at = now() WHERE id = $1 AND revoked_at IS NULL',
      [agentId],
    );
  }
}
