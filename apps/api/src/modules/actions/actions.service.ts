// SPDX-License-Identifier: AGPL-3.0-only
import { createHash } from 'node:crypto';

import { Inject, Injectable } from '@nestjs/common';

import {
  botActionDtoSchema,
  createBotActionRequestSchema,
  createBotActionSchema,
  testBotActionRequestSchema,
  updateBotActionRequestSchema,
  workspaceActionControlSchema,
  type BotActionConfig,
  type BotActionDto,
  type CreateBotActionRequest,
  type TestBotActionRequest,
  type UpdateBotActionRequest,
  type WorkspaceActionControl,
} from '@app/shared';

import { SecretBox } from '../../common/crypto';
import { AppError } from '../../common/errors';
import { newId } from '../../common/ids';
import { AUDIT_LOG, type AuditWriter } from '../../common/ports/audit';
import type { UserId, WorkspaceId } from '../../db/ids';
import { isUniqueViolation } from '../../db/postgres-errors';
import { BotsService } from '../bots';
import type { ActionGateway } from './action-gateway';
import { ACTION_GATEWAY } from './action-gateway';
import {
  assertActionEligible,
  assertResourceOwner,
  buildActionUrl,
  validateActionArguments,
} from './action-policy';
import { ActionsRepository, type BotActionRow } from './actions.repository';

export function actionDefinitionHash(config: BotActionConfig): string {
  const testable = { ...config, enabled: false };
  return createHash('sha256').update(JSON.stringify(testable)).digest('hex');
}

function toConfig(row: BotActionRow): BotActionConfig {
  return createBotActionSchema.parse(row.definition);
}

function iso(value: Date | string | null): string | null {
  if (value === null) return null;
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function queryRows<Row>(value: unknown): Row[] {
  if (!Array.isArray(value)) return [];
  if (value.length === 2 && Array.isArray(value[0])) return value[0] as Row[];
  return value as Row[];
}

@Injectable()
export class ActionsService {
  constructor(
    private readonly bots: BotsService,
    private readonly repository: ActionsRepository,
    private readonly secrets: SecretBox,
    @Inject(AUDIT_LOG) private readonly audit: AuditWriter,
    @Inject(ACTION_GATEWAY) private readonly gateway: ActionGateway,
  ) {}

  async list(workspaceId: WorkspaceId, botId: string): Promise<BotActionDto[]> {
    await this.bots.get(workspaceId, botId);
    const rows = await this.repository.listForBot(workspaceId, botId);
    return Promise.all(rows.map((row) => this.toDto(workspaceId, row)));
  }

  async get(workspaceId: WorkspaceId, botId: string, actionId: string): Promise<BotActionDto> {
    await this.bots.get(workspaceId, botId);
    return this.toDto(workspaceId, await this.requireAction(workspaceId, botId, actionId));
  }

  async create(
    workspaceId: WorkspaceId,
    botId: string,
    input: CreateBotActionRequest,
    actor: UserId,
  ): Promise<BotActionDto> {
    await this.bots.get(workspaceId, botId);
    const parsed = createBotActionRequestSchema.safeParse(input);
    if (!parsed.success) throw new AppError('validation_failed');
    const config = createBotActionSchema.parse(parsed.data);
    if (
      config.enabled ||
      (config.authHeaderName === null && parsed.data.authToken !== undefined) ||
      (config.authHeaderName !== null && parsed.data.authToken === undefined)
    ) {
      throw new AppError('validation_failed');
    }
    const actionId = newId();
    let row: BotActionRow;
    try {
      row = await this.repository.transaction(async (manager) => {
        const created = await this.repository.insertAction(manager, {
          id: actionId,
          workspaceId,
          botId,
          name: config.name,
          definition: config,
          version: 1,
          enabled: false,
        });
        await this.repository.insertVersion(manager, {
          id: newId(),
          workspaceId,
          botId,
          actionId,
          version: 1,
          definition: config,
        });
        if (parsed.data.authToken !== undefined && config.authHeaderName !== null) {
          await this.repository.insertAuthSecret(manager, {
            workspaceId,
            actionId,
            version: 1,
            headerName: config.authHeaderName,
            sealed: this.secrets.seal(parsed.data.authToken),
          });
        }
        return created;
      });
    } catch (error) {
      if (isUniqueViolation(error)) throw new AppError('conflict', { cause: error });
      throw error;
    }
    await this.audit.record({
      workspaceId,
      actorUserId: actor,
      action: 'bot.action_created',
      targetType: 'bot_action',
      targetId: row.id,
      metadata: {
        botId,
        name: row.name,
        enabled: false,
        hasAuth: parsed.data.authToken !== undefined,
      },
    });
    return this.toDto(workspaceId, row);
  }

  async update(
    workspaceId: WorkspaceId,
    botId: string,
    actionId: string,
    input: UpdateBotActionRequest,
    actor: UserId,
  ): Promise<BotActionDto> {
    await this.bots.get(workspaceId, botId);
    const parsed = updateBotActionRequestSchema.safeParse(input);
    if (!parsed.success) throw new AppError('validation_failed');
    const existing = await this.requireAction(workspaceId, botId, actionId);
    if (existing.archived_at !== undefined && existing.archived_at !== null) {
      throw new AppError('not_found');
    }
    const previous = toConfig(existing);
    const next = createBotActionSchema.safeParse({
      ...previous,
      ...parsed.data,
      authToken: undefined,
    });
    if (!next.success) throw new AppError('validation_failed');
    const config = next.data;
    if (
      config.authHeaderName === null &&
      parsed.data.authToken !== undefined &&
      parsed.data.authToken !== null
    ) {
      throw new AppError('validation_failed');
    }
    const priorHash = actionDefinitionHash(previous);
    const nextHash = actionDefinitionHash(config);
    const contentChanged = priorHash !== nextHash;
    const secretChanged = parsed.data.authToken !== undefined;
    const existingSecret = await this.repository.getAuthSecret(
      workspaceId,
      actionId,
      existing.version,
    );
    if (
      config.enabled &&
      config.authHeaderName !== null &&
      parsed.data.authToken === undefined &&
      existingSecret?.headerName !== config.authHeaderName
    ) {
      throw new AppError('validation_failed');
    }
    if (
      config.enabled &&
      (contentChanged || secretChanged || existing.tested_definition_hash !== nextHash)
    ) {
      throw new AppError('validation_failed');
    }
    const version = existing.version + 1;
    let row: BotActionRow;
    try {
      row = await this.repository.transaction(async (manager) => {
        const locked = await manager.query<BotActionRow[]>(
          'SELECT * FROM bot_actions WHERE workspace_id = $1 AND bot_id = $2 AND id = $3 FOR UPDATE',
          [workspaceId, botId, actionId],
        );
        const current = locked[0];
        if (
          current?.version !== existing.version ||
          (current.archived_at !== undefined && current.archived_at !== null)
        )
          throw new AppError('conflict');
        const currentSecret = await this.repository.getAuthSecret(
          workspaceId,
          actionId,
          current.version,
          manager,
        );
        let token: string | null = null;
        if (config.authHeaderName !== null) {
          if (parsed.data.authToken === null) {
            token = null;
          } else if (typeof parsed.data.authToken === 'string') {
            token = parsed.data.authToken;
          } else if (currentSecret !== null && currentSecret.headerName === config.authHeaderName) {
            token = this.secrets.open(currentSecret);
          }
        }
        const effectiveConfig = {
          ...config,
          enabled: contentChanged || secretChanged ? false : config.enabled,
        };
        const testedHash = contentChanged || secretChanged ? null : current.tested_definition_hash;
        const testedAt = contentChanged || secretChanged ? null : current.tested_at;
        const updated = await manager.query<BotActionRow[]>(
          'UPDATE bot_actions SET name = $4, definition = $5::jsonb, version = $6, enabled = $7,\n' +
            'tested_definition_hash = $8, tested_at = $9, updated_at = now()\n' +
            'WHERE workspace_id = $1 AND bot_id = $2 AND id = $3 RETURNING *',
          [
            workspaceId,
            botId,
            actionId,
            effectiveConfig.name,
            JSON.stringify(effectiveConfig),
            version,
            effectiveConfig.enabled,
            testedHash,
            testedAt,
          ],
        );
        const updatedRow = queryRows<BotActionRow>(updated)[0];
        if (updatedRow === undefined) throw new AppError('not_found');
        await this.repository.insertVersion(manager, {
          id: newId(),
          workspaceId,
          botId,
          actionId,
          version,
          definition: effectiveConfig,
        });
        if (token !== null && effectiveConfig.authHeaderName !== null) {
          await this.repository.insertAuthSecret(manager, {
            workspaceId,
            actionId,
            version,
            headerName: effectiveConfig.authHeaderName,
            sealed: this.secrets.seal(token),
          });
        }
        return updatedRow;
      });
    } catch (error) {
      if (isUniqueViolation(error)) throw new AppError('conflict', { cause: error });
      throw error;
    }
    await this.audit.record({
      workspaceId,
      actorUserId: actor,
      action: 'bot.action_updated',
      targetType: 'bot_action',
      targetId: row.id,
      metadata: {
        botId,
        version: row.version,
        enabled: row.enabled,
        configurationChanged: contentChanged || secretChanged,
      },
    });
    return this.toDto(workspaceId, row);
  }

  async remove(
    workspaceId: WorkspaceId,
    botId: string,
    actionId: string,
    actor: UserId,
  ): Promise<void> {
    await this.bots.get(workspaceId, botId);
    const row = await this.requireAction(workspaceId, botId, actionId);
    await this.repository.transaction(async (manager) => {
      await manager.query(
        'UPDATE bot_actions SET enabled = false, archived_at = now(), updated_at = now()\n' +
          'WHERE workspace_id = $1 AND bot_id = $2 AND id = $3',
        [workspaceId, botId, actionId],
      );
    });
    await this.audit.record({
      workspaceId,
      actorUserId: actor,
      action: 'bot.action_deleted',
      targetType: 'bot_action',
      targetId: row.id,
      metadata: { botId, version: row.version },
    });
  }

  async test(
    workspaceId: WorkspaceId,
    botId: string,
    actionId: string,
    input: TestBotActionRequest,
    actor: UserId,
  ): Promise<{
    ok: true;
    actionId: string;
    version: number;
    preconditionStatus: number;
    readbackStatus: number;
  }> {
    await this.bots.get(workspaceId, botId);
    const parsed = testBotActionRequestSchema.safeParse(input);
    if (!parsed.success) throw new AppError('validation_failed');
    const row = await this.requireAction(workspaceId, botId, actionId);
    const config = toConfig(row);
    const args = validateActionArguments(config, parsed.data.arguments);
    const identity = parsed.data.identity;
    if (identity[config.resourceOwner.identityField] === null)
      throw new AppError('validation_failed');
    if (parsed.data.authToken !== undefined && config.authHeaderName === null) {
      throw new AppError('validation_failed');
    }
    const saved = await this.repository.getAuthSecret(workspaceId, actionId, row.version);
    if (
      config.authHeaderName !== null &&
      saved?.headerName !== config.authHeaderName &&
      parsed.data.authToken === undefined
    ) {
      throw new AppError('internal_error');
    }
    if (
      saved !== null &&
      saved.headerName !== config.authHeaderName &&
      parsed.data.authToken === undefined
    )
      throw new AppError('internal_error');
    if (config.authHeaderName === null && saved !== null) throw new AppError('internal_error');
    const token = parsed.data.authToken ?? (saved === null ? null : this.secrets.open(saved));
    const headers =
      token !== null && config.authHeaderName !== null ? { [config.authHeaderName]: token } : {};
    const route =
      config.privateConnectionId === null
        ? undefined
        : {
            workspaceId,
            connectionId: config.privateConnectionId,
            actionId,
            actionVersion: row.version,
          };

    const eligibilityUrl = buildActionUrl(
      config.precondition.endpoint,
      config.precondition.query,
      args,
      identity,
    );
    const eligibility = await this.gateway.read(eligibilityUrl, config.timeoutMs, headers, route);
    if (!eligibility.ok) throw new AppError('internal_error');
    assertResourceOwner(config.precondition.resourceOwner, eligibility.body, identity);
    assertActionEligible(config, eligibility.body);

    const readbackUrl = buildActionUrl(
      config.verification.endpoint,
      config.verification.query,
      args,
      identity,
    );
    const readback = await this.gateway.read(readbackUrl, config.timeoutMs, headers, route);
    if (!readback.ok) throw new AppError('internal_error');
    assertResourceOwner(config.verification.resourceOwner, readback.body, identity);

    const hash = actionDefinitionHash(config);
    await this.repository.setTested(workspaceId, botId, actionId, hash);
    await this.audit.record({
      workspaceId,
      actorUserId: actor,
      action: 'bot.action_tested',
      targetType: 'bot_action',
      targetId: actionId,
      metadata: {
        botId,
        version: row.version,
        endpointOrigin: new URL(config.endpoint).origin,
        preconditionStatus: eligibility.status,
        readbackStatus: readback.status,
        usedTemporaryAuth: parsed.data.authToken !== undefined,
      },
    });
    return {
      ok: true,
      actionId,
      version: row.version,
      preconditionStatus: eligibility.status,
      readbackStatus: readback.status,
    };
  }

  async control(workspaceId: WorkspaceId): Promise<WorkspaceActionControl> {
    const control = await this.repository.getControl(workspaceId);
    return workspaceActionControlSchema.parse({
      enabled: control?.enabled ?? false,
      updatedAt: iso(control?.updated_at ?? null),
    });
  }

  async setControl(
    workspaceId: WorkspaceId,
    enabled: boolean,
    actor: UserId,
  ): Promise<WorkspaceActionControl> {
    const parsed = workspaceActionControlSchema.safeParse({ enabled, updatedAt: null });
    if (!parsed.success) throw new AppError('validation_failed');
    const row = await this.repository.setControl(workspaceId, enabled);
    await this.audit.record({
      workspaceId,
      actorUserId: actor,
      action: 'workspace.action_control_changed',
      targetType: 'workspace',
      targetId: workspaceId,
      metadata: { enabled: row.enabled },
    });
    return workspaceActionControlSchema.parse({
      enabled: row.enabled,
      updatedAt: iso(row.updated_at),
    });
  }

  private async requireAction(workspaceId: WorkspaceId, botId: string, actionId: string) {
    const row = await this.repository.findById(workspaceId, botId, actionId);
    if (row === null || (row.archived_at !== undefined && row.archived_at !== null)) {
      throw new AppError('not_found');
    }
    return row;
  }

  private async toDto(workspaceId: WorkspaceId, row: BotActionRow): Promise<BotActionDto> {
    const config = toConfig(row);
    const secret = await this.repository.getAuthSecret(workspaceId, row.id, row.version);
    return botActionDtoSchema.parse({
      ...config,
      id: row.id,
      botId: row.bot_id,
      version: row.version,
      hasAuth: secret !== null,
      createdAt: iso(row.created_at),
      updatedAt: iso(row.updated_at),
      testedAt: iso(row.tested_at),
    });
  }
}
