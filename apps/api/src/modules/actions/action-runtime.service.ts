// SPDX-License-Identifier: AGPL-3.0-only
import { createHash } from 'node:crypto';

import { Inject, Injectable } from '@nestjs/common';

import {
  botActionRunDtoSchema,
  createBotActionSchema,
  type BotActionConfig,
  type BotActionRunDto,
  type BotActionRunStatus,
} from '@app/shared';

import { SecretBox } from '../../common/crypto';
import { AppError } from '../../common/errors';
import { newId } from '../../common/ids';
import { AUDIT_LOG, type AuditWriter } from '../../common/ports/audit';
import type { ContactId, ConversationId, UserId, WorkspaceId } from '../../db/ids';
import { BotsService } from '../bots';
import { ContactsRepository } from '../conversations';
import type { ActionGateway } from './action-gateway';
import { ACTION_GATEWAY } from './action-gateway';
import {
  actionVerificationResult,
  assertActionEligible,
  assertResourceOwner,
  buildActionBody,
  buildActionUrl,
  validateActionArguments,
} from './action-policy';
import { ActionsRepository, type ActionRunRow, type BotActionRow } from './actions.repository';
import { actionDefinitionHash } from './actions.service';
import type { PrivateActionRoute } from './private-egress.service';

interface RunPayload {
  arguments: Record<string, unknown>;
  identity: { externalId: string | null; email: string | null };
}

interface PrepareActionRun {
  workspaceId: WorkspaceId;
  botId: string;
  actionId: string;
  contactId: ContactId;
  conversationId: ConversationId;
  idempotencyKey: string;
  arguments: unknown;
  procedureRunId?: string;
}

function iso(value: Date | string | null): string | null {
  if (value === null) return null;
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function identityForContact(contact: {
  externalId: string | null;
  identityVerifiedEmail: string | null;
  identityVerificationMethod: 'host_assertion' | 'email_otp' | null;
  identityVerifiedAt: Date | null;
}): { externalId: string | null; email: string | null } {
  if (contact.identityVerifiedAt === null || contact.identityVerificationMethod === null) {
    throw new AppError('unauthorized');
  }
  return {
    externalId: contact.identityVerificationMethod === 'host_assertion' ? contact.externalId : null,
    email: contact.identityVerifiedEmail,
  };
}

@Injectable()
export class ActionRuntimeService {
  constructor(
    private readonly bots: BotsService,
    private readonly contacts: ContactsRepository,
    private readonly repository: ActionsRepository,
    private readonly secrets: SecretBox,
    @Inject(AUDIT_LOG) private readonly audit: AuditWriter,
    @Inject(ACTION_GATEWAY) private readonly gateway: ActionGateway,
  ) {}

  /** Creates one durable request. Retrying the same key and arguments returns the same run. */
  async prepareRun(input: PrepareActionRun): Promise<BotActionRunDto> {
    const bot = await this.bots.get(input.workspaceId, input.botId);
    const row = await this.repository.findById(input.workspaceId, input.botId, input.actionId);
    if (row === null || (row.archived_at !== undefined && row.archived_at !== null))
      throw new AppError('not_found');
    const config = this.readConfig(row);
    if (
      !(await this.workspaceActionsEnabled(input.workspaceId)) ||
      !this.actionTested(row, config)
    ) {
      throw new AppError('forbidden');
    }
    if (!row.enabled) throw new AppError('not_found');
    if (!/^[a-zA-Z0-9._:-]{1,200}$/.test(input.idempotencyKey)) {
      throw new AppError('validation_failed');
    }
    const args = validateActionArguments(config, input.arguments);
    const route = this.privateRoute(input.workspaceId, row.id, row.version, config);
    const identity = await this.verifiedIdentity(input.workspaceId, input.contactId);
    if (identity[config.resourceOwner.identityField] === null) throw new AppError('unauthorized');
    if (
      !(await this.repository.conversationMatches(
        input.workspaceId,
        input.botId,
        input.contactId,
        input.conversationId,
      ))
    ) {
      throw new AppError('not_found');
    }

    const requestHash = createHash('sha256')
      .update(
        JSON.stringify({
          actionVersion: row.version,
          procedureRunId: input.procedureRunId ?? null,
          contactId: input.contactId,
          arguments: Object.fromEntries(
            Object.entries(args).sort(([a], [b]) => a.localeCompare(b)),
          ),
          identity,
        }),
      )
      .digest('hex');
    const existing = await this.repository.findByIdempotencyKey(
      input.workspaceId,
      input.actionId,
      input.idempotencyKey,
    );
    if (existing !== null) {
      if (existing.request_hash !== requestHash) throw new AppError('conflict');
      return this.runDto(input.workspaceId, existing);
    }

    const auth = await this.authorization(input.workspaceId, row, config);
    const eligibility = await this.read(
      config.precondition.endpoint,
      config.precondition.query,
      args,
      identity,
      config,
      auth,
      route,
    );
    if (!eligibility.ok) throw new AppError('internal_error');
    assertResourceOwner(config.precondition.resourceOwner, eligibility.body, identity);
    assertActionEligible(config, eligibility.body);

    const requiresConfirmation = config.requiresCustomerConfirmation;
    const requiresApproval = config.requiresAgentApproval;
    const status: BotActionRunStatus = requiresConfirmation
      ? 'pending_confirmation'
      : requiresApproval
        ? 'pending_approval'
        : 'ready';
    const payload: RunPayload = { arguments: args, identity };
    const result = await this.repository.createRun(input.workspaceId, {
      id: newId(),
      botId: bot.id,
      actionId: row.id,
      actionVersion: row.version,
      conversationId: input.conversationId,
      contactId: input.contactId,
      idempotencyKey: input.idempotencyKey,
      requestHash,
      payload: this.secrets.seal(JSON.stringify(payload)),
      status,
      callsPerHour: config.callsPerHour,
      requiresConfirmation,
      requiresApproval,
      procedureRunId: input.procedureRunId ?? null,
    });
    if (result.row.request_hash !== requestHash) throw new AppError('conflict');
    return this.runDto(input.workspaceId, result.row);
  }

  async confirmRun(
    workspaceId: WorkspaceId,
    runId: string,
    contactId: ContactId,
    botId: string,
  ): Promise<BotActionRunDto> {
    const run = await this.repository.findRunForBot(workspaceId, botId, runId);
    if (run === null) throw new AppError('not_found');
    if (run.contact_id !== contactId) throw new AppError('not_found');
    const currentIdentity = await this.verifiedIdentity(workspaceId, contactId);
    const payload = this.openPayload(run);
    if (JSON.stringify(currentIdentity) !== JSON.stringify(payload.identity)) {
      throw new AppError('unauthorized');
    }
    const version = await this.repository.findVersion(
      workspaceId,
      run.action_id,
      run.action_version,
    );
    if (version === null) throw new AppError('not_found');
    const config = createBotActionSchema.parse(version.definition);
    const nextStatus = config.requiresAgentApproval ? 'pending_approval' : 'ready';
    if (!(await this.repository.confirmRun(workspaceId, runId, nextStatus))) {
      throw new AppError('conflict');
    }
    return this.runDto(workspaceId, await this.requireRun(workspaceId, runId));
  }

  async getRun(workspaceId: WorkspaceId, runId: string): Promise<BotActionRunDto> {
    return this.runDto(workspaceId, await this.requireRun(workspaceId, runId));
  }

  async decideApproval(
    workspaceId: WorkspaceId,
    runId: string,
    actor: UserId,
    approved: boolean,
  ): Promise<BotActionRunDto> {
    if (typeof approved !== 'boolean') throw new AppError('validation_failed');
    const run = await this.requireRun(workspaceId, runId);
    if (!(await this.repository.approveRun(workspaceId, runId, actor, approved))) {
      throw new AppError('conflict');
    }
    await this.audit.record({
      workspaceId,
      actorUserId: actor,
      action: approved ? 'bot.action_approved' : 'bot.action_rejected',
      targetType: 'bot_action_run',
      targetId: runId,
      metadata: { actionId: run.action_id, actionVersion: run.action_version },
    });
    return this.runDto(workspaceId, await this.requireRun(workspaceId, runId));
  }

  /** A ready run can be claimed once. Ambiguous writes are verified by read-back and never retried. */
  async executeRun(workspaceId: WorkspaceId, runId: string): Promise<BotActionRunDto> {
    let run = await this.requireRun(workspaceId, runId);
    if (run.status !== 'ready') return this.runDto(workspaceId, run);
    let current = await this.currentAction(workspaceId, run);
    if (current === null || !(await this.workspaceActionsEnabled(workspaceId))) {
      await this.repository.cancelRun(workspaceId, runId, ['ready']);
      return this.runDto(workspaceId, await this.requireRun(workspaceId, runId));
    }

    const pinned = await this.repository.findVersion(
      workspaceId,
      run.action_id,
      run.action_version,
    );
    if (pinned === null) {
      await this.repository.cancelRun(workspaceId, runId, ['ready']);
      return this.runDto(workspaceId, await this.requireRun(workspaceId, runId));
    }
    const config = createBotActionSchema.parse(pinned.definition);
    const route = this.privateRoute(workspaceId, run.action_id, run.action_version, config);
    let payload: RunPayload;
    try {
      payload = this.openPayload(run);
    } catch {
      await this.repository.cancelRun(workspaceId, runId, ['ready']);
      return this.runDto(workspaceId, await this.requireRun(workspaceId, runId));
    }
    const args = validateActionArguments(config, payload.arguments);
    const identity = await this.verifiedIdentity(workspaceId, run.contact_id);
    if (
      JSON.stringify(identity) !== JSON.stringify(payload.identity) ||
      identity[config.resourceOwner.identityField] === null
    ) {
      await this.repository.cancelRun(workspaceId, runId, ['ready']);
      return this.runDto(workspaceId, await this.requireRun(workspaceId, runId));
    }

    const claimed = await this.repository.claimRun(workspaceId, runId);
    if (claimed === null)
      return this.runDto(workspaceId, await this.requireRun(workspaceId, runId));
    run = claimed;

    current = await this.currentAction(workspaceId, run);
    if (current === null || !(await this.workspaceActionsEnabled(workspaceId))) {
      await this.repository.cancelRun(workspaceId, runId, ['running']);
      return this.runDto(workspaceId, await this.requireRun(workspaceId, runId));
    }
    const freshIdentity = await this.verifiedIdentity(workspaceId, run.contact_id);
    if (JSON.stringify(freshIdentity) !== JSON.stringify(identity)) {
      await this.repository.cancelRun(workspaceId, runId, ['running']);
      return this.runDto(workspaceId, await this.requireRun(workspaceId, runId));
    }
    const auth = await this.authorization(workspaceId, current, config);
    try {
      const eligibility = await this.read(
        config.precondition.endpoint,
        config.precondition.query,
        args,
        identity,
        config,
        auth,
        route,
      );
      if (!eligibility.ok) throw new AppError('internal_error');
      assertResourceOwner(config.precondition.resourceOwner, eligibility.body, identity);
      assertActionEligible(config, eligibility.body);
    } catch {
      await this.repository.failBeforeWrite(workspaceId, runId);
      return this.runDto(workspaceId, await this.requireRun(workspaceId, runId));
    }

    // Recheck the global stop and version after preconditions, immediately before the write.
    current = await this.currentAction(workspaceId, run);
    if (current === null || !(await this.workspaceActionsEnabled(workspaceId))) {
      await this.repository.cancelRun(workspaceId, runId, ['running']);
      return this.runDto(workspaceId, await this.requireRun(workspaceId, runId));
    }
    const writeUrl = buildActionUrl(config.endpoint, config.query, args, identity);
    const body = buildActionBody(config, args, identity);
    let upstreamStatus: number | null;
    try {
      upstreamStatus = await this.gateway.write(
        writeUrl,
        config.method,
        body,
        config.timeoutMs,
        run.idempotency_key,
        auth,
        route,
      );
    } catch {
      upstreamStatus = null;
    }

    let outcome: ReturnType<typeof actionVerificationResult> = {
      status: 'unknown',
      result: {},
    };
    try {
      const readback = await this.read(
        config.verification.endpoint,
        config.verification.query,
        args,
        identity,
        config,
        auth,
        route,
      );
      if (readback.ok) {
        outcome = actionVerificationResult(config, readback.body, identity);
      }
    } catch {
      // A missing or foreign read-back is ambiguous; never retry or report success.
    }
    await this.repository.finishRunWithReceipt(workspaceId, run, {
      id: newId(),
      status: outcome.status,
      upstreamStatus:
        upstreamStatus !== null && upstreamStatus >= 100 && upstreamStatus <= 599
          ? upstreamStatus
          : null,
      result: outcome.result,
    });
    return this.runDto(workspaceId, await this.requireRun(workspaceId, runId));
  }

  private async currentAction(
    workspaceId: WorkspaceId,
    run: ActionRunRow,
  ): Promise<BotActionRow | null> {
    const row = await this.repository.findById(workspaceId, run.bot_id, run.action_id);
    if (
      row === null ||
      (row.archived_at !== undefined && row.archived_at !== null) ||
      !row.enabled ||
      row.version !== run.action_version
    ) {
      return null;
    }
    const config = this.readConfig(row);
    return this.actionTested(row, config) ? row : null;
  }

  private readConfig(row: BotActionRow): BotActionConfig {
    return createBotActionSchema.parse(row.definition);
  }

  private actionTested(row: BotActionRow, config: BotActionConfig): boolean {
    return row.tested_definition_hash === actionDefinitionHash(config);
  }

  private async workspaceActionsEnabled(workspaceId: WorkspaceId): Promise<boolean> {
    return (await this.repository.getControl(workspaceId))?.enabled === true;
  }

  private async verifiedIdentity(
    workspaceId: WorkspaceId,
    contactId: string,
  ): Promise<{ externalId: string | null; email: string | null }> {
    const contact = await this.contacts.getById(workspaceId, contactId);
    return identityForContact(contact);
  }

  private async authorization(
    workspaceId: WorkspaceId,
    row: BotActionRow,
    config: BotActionConfig,
  ): Promise<Record<string, string>> {
    const secret = await this.repository.getAuthSecret(workspaceId, row.id, row.version);
    if (secret === null) {
      if (config.authHeaderName !== null) throw new AppError('internal_error');
      return {};
    }
    if (secret.headerName !== config.authHeaderName) throw new AppError('internal_error');
    return { [secret.headerName]: this.secrets.open(secret) };
  }

  private async read(
    endpoint: string,
    bindings: BotActionConfig['query'],
    args: Record<string, unknown>,
    identity: { externalId: string | null; email: string | null },
    config: BotActionConfig,
    headers: Record<string, string>,
    route?: PrivateActionRoute,
  ) {
    const url = buildActionUrl(endpoint, bindings, args, identity);
    return this.gateway.read(url, config.timeoutMs, headers, route);
  }

  private privateRoute(
    workspaceId: string,
    actionId: string,
    actionVersion: number,
    config: BotActionConfig,
  ): PrivateActionRoute | undefined {
    return config.privateConnectionId === null
      ? undefined
      : {
          workspaceId,
          connectionId: config.privateConnectionId,
          actionId,
          actionVersion,
        };
  }

  private async requireRun(workspaceId: WorkspaceId, runId: string): Promise<ActionRunRow> {
    const run = await this.repository.findRun(workspaceId, runId);
    if (run === null) throw new AppError('not_found');
    return run;
  }

  private openPayload(run: ActionRunRow): RunPayload {
    try {
      const value: unknown = JSON.parse(
        this.secrets.open({
          ciphertext: run.payload_ciphertext,
          iv: run.payload_iv,
          tag: run.payload_tag,
          keyVersion: run.payload_key_version,
        }),
      );
      if (
        value === null ||
        typeof value !== 'object' ||
        !('arguments' in value) ||
        !('identity' in value)
      ) {
        throw new Error('invalid action payload');
      }
      return value as RunPayload;
    } catch {
      throw new AppError('internal_error');
    }
  }

  private async runDto(workspaceId: WorkspaceId, run: ActionRunRow): Promise<BotActionRunDto> {
    const receipt = await this.repository.findReceipt(workspaceId, run.id);
    return botActionRunDtoSchema.parse({
      id: run.id,
      actionId: run.action_id,
      actionVersion: run.action_version,
      conversationId: run.conversation_id,
      status: run.status as BotActionRunStatus,
      confirmationExpiresAt: iso(run.confirmation_expires_at),
      approvalExpiresAt: iso(run.approval_expires_at),
      ...(receipt === null
        ? {}
        : {
            receipt: {
              id: receipt.id,
              actionId: receipt.action_id,
              actionVersion: receipt.action_version,
              status: receipt.status,
              idempotencyKey: receipt.idempotency_key,
              evidenceSource: receipt.evidence_source,
              upstreamStatus: receipt.upstream_status,
              verifiedAt: iso(receipt.verified_at),
              result: receipt.result,
              createdAt: iso(receipt.created_at),
            },
          }),
      createdAt: iso(run.created_at),
      updatedAt: iso(run.updated_at),
    });
  }
}
