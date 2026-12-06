// SPDX-License-Identifier: AGPL-3.0-only
import { Inject, Injectable } from '@nestjs/common';
import { z } from 'zod';

import { SecretBox, randomToken, sha256Hex, timingSafeEqualStr } from '../../common/crypto';
import { AppError } from '../../common/errors';
import { newId } from '../../common/ids';
import { AUDIT_LOG, type AuditWriter } from '../../common/ports/audit';
import { PrivateEgressRepository } from './private-egress.repository';

const agentJobPayloadSchema = z.object({
  url: z.string().max(4_000),
  method: z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']),
  headers: z.record(z.string(), z.string().max(8_192)).default({}),
  body: z.record(z.string(), z.unknown()).nullable(),
  timeoutMs: z.number().int().min(500).max(10_000),
  expectJson: z.boolean(),
});

const agentResultSchema = z.object({
  status: z.number().int().min(0).max(599),
  ok: z.boolean(),
  body: z.unknown().nullable(),
});

export interface PrivateActionRoute {
  workspaceId: string;
  connectionId: string;
  actionId: string;
  actionVersion: number;
}

export interface PrivateEgressJob {
  id: string;
  workspaceId: string;
  connectionId: string;
  actionId: string;
  actionVersion: number;
  url: string;
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  headers: Record<string, string>;
  body: Record<string, unknown> | null;
  timeoutMs: number;
  expectJson: boolean;
}

const ONLINE_WINDOW_MS = 120_000;
const MAX_REQUEST_BYTES = 64 * 1024;
const MAX_RESULT_BYTES = 128 * 1024;
const BLOCKED_HEADERS = new Set([
  'connection',
  'content-length',
  'cookie',
  'forwarded',
  'host',
  'keep-alive',
  'proxy-authorization',
  'set-cookie',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
]);

function bearerToken(header: string | undefined): string {
  const match = /^Bearer\s+(\S{40,256})$/i.exec(header ?? '');
  if (match?.[1] === undefined) throw new AppError('unauthorized');
  return match[1];
}

function agentIdFromToken(token: string): string {
  const match = /^egress_([0-9a-f-]{36})_[A-Za-z0-9_-]{40,}$/i.exec(token);
  if (match?.[1] === undefined) throw new AppError('unauthorized');
  return match[1];
}

function allowedOrigin(value: string): string {
  if (!URL.canParse(value)) throw new AppError('validation_failed');
  const url = new URL(value);
  if (
    (url.protocol !== 'https:' && url.protocol !== 'http:') ||
    url.username !== '' ||
    url.password !== '' ||
    url.pathname !== '/' ||
    url.search !== '' ||
    url.hash !== ''
  ) {
    throw new AppError('validation_failed', {
      message: 'Enter one HTTP or HTTPS origin without credentials, path, query, or fragment.',
    });
  }
  return url.origin;
}

function boundedJson(value: unknown, maximum: number): string {
  let encoded: string;
  try {
    encoded = JSON.stringify(value);
  } catch {
    throw new AppError('validation_failed');
  }
  if (Buffer.byteLength(encoded) > maximum) {
    throw new AppError('payload_too_large');
  }
  return encoded;
}

function validRequestHeaders(headers: Record<string, string>): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers)) {
    const normalized = name.toLowerCase();
    if (
      !/^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,64}$/.test(name) ||
      BLOCKED_HEADERS.has(normalized) ||
      normalized.startsWith('x-forwarded-') ||
      normalized.startsWith('proxy-') ||
      normalized.startsWith('sec-')
    ) {
      throw new AppError('forbidden');
    }
    result[name] = value;
  }
  return result;
}

@Injectable()
export class PrivateEgressService {
  constructor(
    private readonly repository: PrivateEgressRepository,
    private readonly secrets: SecretBox,
    @Inject(AUDIT_LOG) private readonly audit: AuditWriter,
  ) {}

  async createAgent(
    workspaceId: string,
    actorUserId: string,
    rawName: unknown,
  ): Promise<{ id: string; name: string; token: string; tokenSuffix: string }> {
    const name = z.string().trim().min(1).max(100).parse(rawName);
    const id = newId();
    const token = this.newAgentToken(id);
    const tokenSuffix = token.slice(-8);
    await this.repository.createAgent({
      id,
      workspaceId,
      name,
      tokenHash: sha256Hex(token),
      tokenSuffix,
    });
    await this.audit.record({
      workspaceId,
      actorUserId,
      action: 'private_egress.agent_created',
      targetType: 'private_egress_agent',
      targetId: id,
      metadata: { name },
    });
    return { id, name, token, tokenSuffix };
  }

  async rotateAgentToken(workspaceId: string, actorUserId: string, agentId: string) {
    const token = this.newAgentToken(agentId);
    const tokenSuffix = token.slice(-8);
    if (
      !(await this.repository.rotateAgentToken(workspaceId, agentId, sha256Hex(token), tokenSuffix))
    ) {
      throw new AppError('not_found');
    }
    await this.audit.record({
      workspaceId,
      actorUserId,
      action: 'private_egress.agent_token_rotated',
      targetType: 'private_egress_agent',
      targetId: agentId,
      metadata: { tokenSuffix },
    });
    return { token, tokenSuffix };
  }

  async revokeAgent(workspaceId: string, actorUserId: string, agentId: string): Promise<void> {
    if (!(await this.repository.revokeAgent(workspaceId, agentId))) throw new AppError('not_found');
    await this.audit.record({
      workspaceId,
      actorUserId,
      action: 'private_egress.agent_revoked',
      targetType: 'private_egress_agent',
      targetId: agentId,
      metadata: {},
    });
  }

  async listAgents(workspaceId: string) {
    const now = Date.now();
    return (await this.repository.listAgents(workspaceId)).map((row) => {
      const lastSeenAt =
        row.last_seen_at === null ? null : new Date(row.last_seen_at).toISOString();
      return {
        id: row.id,
        name: row.name,
        tokenSuffix: row.token_suffix.trim(),
        revokedAt: row.revoked_at === null ? null : new Date(row.revoked_at).toISOString(),
        lastSeenAt,
        online:
          row.revoked_at === null &&
          row.last_seen_at !== null &&
          now - new Date(row.last_seen_at).getTime() < ONLINE_WINDOW_MS,
        createdAt: new Date(row.created_at).toISOString(),
      };
    });
  }

  async createConnection(
    workspaceId: string,
    actorUserId: string,
    input: { agentId: string; name: string; origin: string },
  ) {
    const parsed = z
      .object({
        agentId: z.uuid(),
        name: z.string().trim().min(1).max(100),
        origin: z.string().trim().min(8).max(2_000),
      })
      .parse(input);
    const row = await this.repository.createConnection({
      id: newId(),
      workspaceId,
      agentId: parsed.agentId,
      name: parsed.name,
      origin: allowedOrigin(parsed.origin),
    });
    if (row === null) throw new AppError('not_found');
    await this.audit.record({
      workspaceId,
      actorUserId,
      action: 'private_egress.connection_created',
      targetType: 'private_egress_connection',
      targetId: row.id,
      metadata: { agentId: row.agent_id, name: row.name, origin: row.origin },
    });
    return this.connectionDto(row);
  }

  async listConnections(workspaceId: string) {
    return (await this.repository.listConnections(workspaceId)).map((row) =>
      this.connectionDto(row),
    );
  }

  async setConnectionEnabled(
    workspaceId: string,
    actorUserId: string,
    connectionId: string,
    enabled: boolean,
  ) {
    if (typeof enabled !== 'boolean') throw new AppError('validation_failed');
    if (!(await this.repository.setConnectionEnabled(workspaceId, connectionId, enabled))) {
      throw new AppError('not_found');
    }
    await this.audit.record({
      workspaceId,
      actorUserId,
      action: enabled ? 'private_egress.connection_enabled' : 'private_egress.connection_disabled',
      targetType: 'private_egress_connection',
      targetId: connectionId,
      metadata: {},
    });
    const row = await this.repository.connection(workspaceId, connectionId);
    if (row === null) throw new AppError('not_found');
    return this.connectionDto(row);
  }

  async request(
    route: PrivateActionRoute,
    url: URL,
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    headers: Record<string, string>,
    body: Record<string, unknown> | null,
    timeoutMs: number,
    expectJson: boolean,
  ): Promise<{ status: number; ok: boolean; body: unknown }> {
    const connection = await this.repository.connection(route.workspaceId, route.connectionId);
    if (
      connection === null ||
      !connection.enabled ||
      connection.agent_revoked_at !== null ||
      connection.agent_last_seen_at === null ||
      Date.now() - new Date(connection.agent_last_seen_at).getTime() >= ONLINE_WINDOW_MS
    ) {
      return { status: 0, ok: false, body: null };
    }
    if (
      (url.protocol !== 'https:' && url.protocol !== 'http:') ||
      url.origin !== connection.origin ||
      url.username !== '' ||
      url.password !== '' ||
      url.hash !== ''
    ) {
      throw new AppError('forbidden');
    }
    const safeHeaders = validRequestHeaders(headers);
    const payload = agentJobPayloadSchema.parse({
      url: url.href,
      method,
      headers: safeHeaders,
      body,
      timeoutMs,
      expectJson,
    });
    const encoded = boundedJson(payload, MAX_REQUEST_BYTES);
    const requestId = newId();
    const created = await this.repository.createRequest({
      id: requestId,
      workspaceId: route.workspaceId,
      agentId: connection.agent_id,
      connectionId: connection.id,
      actionId: route.actionId,
      actionVersion: route.actionVersion,
      isWrite: method !== 'GET',
      sealed: this.secrets.seal(encoded),
      timeoutMs,
    });
    if (!created) return { status: 0, ok: false, body: null };

    const deadline = Date.now() + timeoutMs + 1_000;
    while (Date.now() < deadline) {
      const result = await this.repository.requestResult(route.workspaceId, requestId);
      if (result === null || ['failed', 'expired'].includes(result.status)) {
        return { status: 0, ok: false, body: null };
      }
      if (result.status === 'complete') {
        if (
          result.response_ciphertext === null ||
          result.response_iv === null ||
          result.response_tag === null ||
          result.response_key_version === null
        ) {
          return { status: 0, ok: false, body: null };
        }
        try {
          const response = agentResultSchema.parse(
            JSON.parse(
              this.secrets.open({
                ciphertext: result.response_ciphertext,
                iv: result.response_iv,
                tag: result.response_tag,
                keyVersion: result.response_key_version,
              }),
            ) as unknown,
          );
          return response;
        } catch {
          return { status: 0, ok: false, body: null };
        }
      }
      await new Promise<void>((resolve) => setTimeout(resolve, 75));
    }
    await this.repository.expireRequest(route.workspaceId, requestId);
    return { status: 0, ok: false, body: null };
  }

  async claimJob(authorization: string | undefined): Promise<PrivateEgressJob | null> {
    const agent = await this.authenticateAgent(authorization);
    await this.repository.heartbeatAgent(agent.id);
    const request = await this.repository.claimRequest(agent.id);
    if (request === null) return null;
    const payload = agentJobPayloadSchema.parse(JSON.parse(this.secrets.open(request)) as unknown);
    return {
      id: request.id,
      workspaceId: request.workspace_id,
      connectionId: request.connection_id,
      actionId: request.action_id,
      actionVersion: request.action_version,
      ...payload,
    };
  }

  async completeJob(
    authorization: string | undefined,
    requestId: string,
    rawResult: unknown,
  ): Promise<void> {
    const agent = await this.authenticateAgent(authorization);
    const parsed = agentResultSchema.parse(rawResult);
    const encoded = boundedJson(parsed, MAX_RESULT_BYTES);
    const sealed = this.secrets.seal(encoded);
    const completed = await this.repository.completeRequest(agent.id, requestId, sealed, null);
    if (!completed) throw new AppError('conflict');
    await this.repository.heartbeatAgent(agent.id);
  }

  async failJob(
    authorization: string | undefined,
    requestId: string,
    errorCode: string,
  ): Promise<void> {
    const agent = await this.authenticateAgent(authorization);
    if (!['request_failed', 'response_too_large', 'invalid_response'].includes(errorCode)) {
      throw new AppError('validation_failed');
    }
    const completed = await this.repository.completeRequest(agent.id, requestId, null, errorCode);
    if (!completed) throw new AppError('conflict');
    await this.repository.heartbeatAgent(agent.id);
  }

  private async authenticateAgent(authorization: string | undefined) {
    const token = bearerToken(authorization);
    const agent = await this.repository.agentCredentials(agentIdFromToken(token));
    if (agent === null) throw new AppError('unauthorized');
    if (agent.revoked_at !== null || !timingSafeEqualStr(agent.token_hash, sha256Hex(token))) {
      throw new AppError('unauthorized');
    }
    return agent;
  }

  private newAgentToken(agentId: string): string {
    return `egress_${agentId}_${randomToken(32)}`;
  }

  private connectionDto(row: {
    id: string;
    agent_id: string;
    agent_name: string;
    agent_revoked_at: Date | null;
    agent_last_seen_at: Date | null;
    name: string;
    origin: string;
    enabled: boolean;
    created_at: Date;
    updated_at: Date;
  }) {
    const lastSeenAt =
      row.agent_last_seen_at === null ? null : new Date(row.agent_last_seen_at).toISOString();
    return {
      id: row.id,
      agentId: row.agent_id,
      agentName: row.agent_name,
      name: row.name,
      origin: row.origin,
      enabled: row.enabled && row.agent_revoked_at === null,
      agentOnline:
        row.agent_revoked_at === null &&
        lastSeenAt !== null &&
        Date.now() - new Date(lastSeenAt).getTime() < ONLINE_WINDOW_MS,
      agentLastSeenAt: lastSeenAt,
      createdAt: new Date(row.created_at).toISOString(),
      updatedAt: new Date(row.updated_at).toISOString(),
    };
  }
}
