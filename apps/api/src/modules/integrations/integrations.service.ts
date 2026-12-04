// SPDX-License-Identifier: AGPL-3.0-only
import { Inject, Injectable, Logger } from '@nestjs/common';
import { DataSource } from 'typeorm';

import type {
  ConnectIntegrationRequest,
  IntegrationDeliveryDto,
  IntegrationDto,
  IntegrationStatus,
  ZendeskCaseStatus,
} from '@app/shared';
import { connectIntegrationRequestSchema, zendeskCaseStatusSchema } from '@app/shared';

import { Clock } from '../../common/clock';
import { SecretBox, sha256Hex, timingSafeEqualStr } from '../../common/crypto';
import { AppError } from '../../common/errors';
import { AUDIT_LOG, type AuditWriter } from '../../common/ports/audit';
import { asWorkspaceId, type UserId, type WorkspaceId } from '../../db/ids';
import type {
  ConnectionHealth,
  ConnectorHandleResult,
  IntegrationConnection,
} from './connectors/connector';
import { ConnectorRegistry } from './connectors/connector-registry';
import { crmContextOnly } from './connectors/crm-context';
import {
  ConnectorAuthError,
  ConnectorRejectedError,
  ConnectorTransientError,
} from './connectors/rest-crm-connector';
import { IntegrationDeliveriesRepository } from './integration-deliveries.repository';
import { IntegrationLinksRepository } from './integration-links.repository';
import { toIntegrationDeliveryDto, toIntegrationDto } from './integrations.mapper';
import { IntegrationsRepository } from './integrations.repository';
import { OAuthFlowService } from './oauth-flow.service';

const STATUS_TRANSITIONS: Record<IntegrationStatus, readonly IntegrationStatus[]> = {
  active: ['paused', 'reauth_required', 'error', 'disconnected'],
  paused: ['active', 'disconnected'],
  reauth_required: ['active', 'disconnected'],
  error: ['active', 'paused', 'disconnected'],
  disconnected: [],
};

interface StoredCredentials {
  accessToken: string;
  authMode?: 'bearer' | 'api_key';
  authUser?: string;
  refreshToken?: string;
  tokenExpiresAt?: string;
  baseUrl?: string;
  caseSyncSecret?: string;
}

@Injectable()
export class IntegrationsService {
  private readonly logger = new Logger(IntegrationsService.name);

  constructor(
    private readonly ds: DataSource,
    private readonly integrations: IntegrationsRepository,
    private readonly deliveries: IntegrationDeliveriesRepository,
    private readonly links: IntegrationLinksRepository,
    private readonly secrets: SecretBox,
    @Inject(AUDIT_LOG) private readonly audit: AuditWriter,
    private readonly clock: Clock,
    private readonly registry: ConnectorRegistry,
    private readonly oauth: OAuthFlowService,
  ) {}

  async list(workspaceId: WorkspaceId): Promise<IntegrationDto[]> {
    return (await this.integrations.listForWorkspace(workspaceId)).map(toIntegrationDto);
  }

  async connect(
    workspaceId: WorkspaceId,
    actorUserId: UserId,
    input: ConnectIntegrationRequest,
  ): Promise<IntegrationDto> {
    const parsed = connectIntegrationRequestSchema.safeParse(input);
    if (!parsed.success) {
      throw new AppError('validation_failed', {
        details: parsed.error.issues.map((issue) => ({
          path: issue.path.map(String).join('.'),
          message: issue.message,
        })),
      });
    }
    const data = parsed.data;
    const credentials: StoredCredentials = {
      accessToken: data.accessToken,
      authMode: data.authMode,
      ...(data.authUser === undefined ? {} : { authUser: data.authUser }),
      ...(data.refreshToken === undefined ? {} : { refreshToken: data.refreshToken }),
      ...(data.tokenExpiresAt === undefined ? {} : { tokenExpiresAt: data.tokenExpiresAt }),
      ...(data.baseUrl === undefined ? {} : { baseUrl: data.baseUrl }),
      ...(data.caseSyncSecret === undefined ? {} : { caseSyncSecret: data.caseSyncSecret }),
    };
    const sealed = this.secrets.seal(JSON.stringify(credentials));
    const created = await this.ds.transaction(async (manager) => {
      const integration = await this.integrations.insertIntegration(
        workspaceId,
        {
          provider: data.provider,
          name: data.name,
          status: 'active',
          scopes: [...data.scopes],
          externalAccountId: data.externalAccountId ?? null,
          transcriptSharing: data.settings.transcriptSharing,
          crmContextFields: data.crmContextFields ?? null,
          caseSyncEnabled: data.caseSyncSecret !== undefined,
          lastError: null,
          disconnectedAt: null,
        },
        manager,
      );
      await this.integrations.insertCredential(workspaceId, integration.id, sealed, manager);
      await this.audit.record(
        {
          workspaceId,
          actorUserId,
          action: 'integration.created',
          targetType: 'integration',
          targetId: integration.id,
          metadata: {
            provider: integration.provider,
            name: integration.name,
            scopes: integration.scopes,
            transcriptSharing: integration.transcriptSharing,
            crmContextFields: integration.crmContextFields,
            caseSyncEnabled: integration.caseSyncEnabled,
          },
        },
        manager,
      );
      return integration;
    });
    return toIntegrationDto(created);
  }

  async disconnect(workspaceId: WorkspaceId, actorUserId: UserId, id: string): Promise<void> {
    await this.ds.transaction(async (manager) => {
      const existing = await this.integrations.getById(workspaceId, id, 'not_found', manager);
      if (existing.status !== 'disconnected') {
        this.assertTransition(existing.status, 'disconnected');
        await this.integrations.updateById(
          workspaceId,
          id,
          { status: 'disconnected', disconnectedAt: this.clock.now(), lastError: null },
          manager,
        );
        await this.audit.record(
          {
            workspaceId,
            actorUserId,
            action: 'integration.disconnected',
            targetType: 'integration',
            targetId: id,
            metadata: { provider: existing.provider },
          },
          manager,
        );
      }
      await this.integrations.deleteCredential(workspaceId, id, manager);
    });
  }

  async setStatus(
    workspaceId: WorkspaceId,
    actorUserId: UserId,
    id: string,
    status: Exclude<IntegrationStatus, 'disconnected'>,
  ): Promise<IntegrationDto> {
    return this.ds.transaction(async (manager) => {
      const existing = await this.integrations.getById(workspaceId, id, 'not_found', manager);
      this.assertTransition(existing.status, status);
      const updated = await this.integrations.updateById(
        workspaceId,
        id,
        { status, lastError: status === 'active' ? null : existing.lastError },
        manager,
      );
      await this.audit.record(
        {
          workspaceId,
          actorUserId,
          action: 'integration.updated',
          targetType: 'integration',
          targetId: id,
          metadata: { changed: ['status'], status },
        },
        manager,
      );
      return toIntegrationDto(updated);
    });
  }

  async test(workspaceId: WorkspaceId, actorUserId: UserId, id: string): Promise<ConnectionHealth> {
    const connection = await this.getConnection(workspaceId, id);
    const connector = this.registry.get(connection.provider);
    if (connector === null) {
      throw new AppError('conflict', {
        message: `No connector is registered for ${connection.provider}.`,
      });
    }
    const health = await connector.test(connection);
    await this.audit.record({
      workspaceId,
      actorUserId,
      action: 'integration.tested',
      targetType: 'integration',
      targetId: id,
      metadata: { provider: connection.provider, ok: health.ok },
    });
    if (!health.ok) {
      await this.integrations.updateById(workspaceId, id, {
        status: 'error',
        lastError: health.detail?.slice(0, 500) ?? 'connection_failed',
      });
    }
    return health;
  }

  async receiveZendeskCaseStatus(
    workspaceId: WorkspaceId,
    integrationId: string,
    suppliedSecret: string | undefined,
    input: ZendeskCaseStatus,
  ): Promise<{ accepted: true }> {
    const parsed = zendeskCaseStatusSchema.safeParse(input);
    if (!parsed.success) throw new AppError('validation_failed');
    const integration = await this.integrations.getById(workspaceId, integrationId);
    if (integration.provider !== 'zendesk' || !integration.caseSyncEnabled) {
      throw new AppError('not_found');
    }
    if (suppliedSecret === undefined) throw new AppError('unauthorized');
    const credential = await this.integrations.getCredential(workspaceId, integrationId);
    if (credential === null) throw new AppError('not_found');
    const stored = JSON.parse(
      this.secrets.open({
        ciphertext: credential.ciphertext,
        iv: credential.iv,
        tag: credential.tag,
        keyVersion: credential.keyVersion,
      }),
    ) as StoredCredentials;
    if (
      stored.caseSyncSecret === undefined ||
      suppliedSecret.length < 32 ||
      suppliedSecret.length > 256 ||
      !timingSafeEqualStr(sha256Hex(stored.caseSyncSecret), sha256Hex(suppliedSecret))
    ) {
      throw new AppError('unauthorized');
    }
    return this.ds.transaction(async (manager) => {
      const result = await this.deliveries.updateExternalCaseStatus(
        workspaceId,
        integrationId,
        parsed.data.caseId,
        parsed.data.status,
        new Date(parsed.data.updatedAt),
        manager,
      );
      if (result === null) throw new AppError('not_found');
      if (result.changed) {
        await this.audit.record(
          {
            workspaceId,
            actorUserId: null,
            action: 'integration.case_status_updated',
            targetType: 'integration_delivery',
            targetId: result.deliveryId,
            metadata: {
              integrationId,
              status: parsed.data.status,
              updatedAt: parsed.data.updatedAt,
            },
          },
          manager,
        );
      }
      return { accepted: true };
    });
  }

  async listDeliveries(
    workspaceId: WorkspaceId,
    integrationId: string,
  ): Promise<IntegrationDeliveryDto[]> {
    await this.integrations.getById(workspaceId, integrationId, 'not_found');
    return (await this.deliveries.listForIntegration(workspaceId, integrationId)).map(
      toIntegrationDeliveryDto,
    );
  }

  async handleEvent(
    event: import('./connectors/connector').IntegrationEvent,
    attempt = 1,
    maxAttempts = 6,
  ): Promise<void> {
    const workspaceId = asWorkspaceId(event.workspaceId);
    const connections = await this.integrations.listForWorkspace(workspaceId);
    let retryError: Error | undefined;
    for (const integration of connections) {
      const connector = this.registry.get(integration.provider);
      if (!connector?.supportsEvent(event.type)) continue;
      if (
        event.type === 'handoff.requested' &&
        integration.provider === 'zendesk' &&
        !integration.caseSyncEnabled
      ) {
        await this.deliveries.skip(
          workspaceId,
          integration.id,
          event.id,
          event.type,
          'case_sync_not_configured',
        );
        continue;
      }
      if (integration.status !== 'active') {
        await this.deliveries.skip(
          workspaceId,
          integration.id,
          event.id,
          event.type,
          `integration_${integration.status}`,
        );
        continue;
      }
      if (crmContextOnly(event) && integration.crmContextFields === null) {
        await this.deliveries.skip(
          workspaceId,
          integration.id,
          event.id,
          event.type,
          'crm_context_not_configured',
        );
        continue;
      }
      const started = await this.deliveries.beginAttempt(
        workspaceId,
        integration.id,
        event.id,
        event.type,
      );
      if (!started) continue;
      const startedAt = Date.now();
      try {
        const connection = await this.getConnection(workspaceId, integration.id);
        const result: ConnectorHandleResult = await connector.handle(event, connection);
        const contactId =
          typeof event.data === 'object' && event.data !== null && 'contactId' in event.data
            ? event.data.contactId
            : undefined;
        if (typeof contactId === 'string' && result.externalObjectId !== undefined) {
          await this.links.upsert(workspaceId, {
            integrationId: integration.id,
            contactId,
            objectType: result.externalObjectType ?? 'contact',
            externalObjectId: result.externalObjectId,
            idempotencyKey: result.idempotencyKey ?? event.id,
          });
        }
        await this.deliveries.finishAttempt(workspaceId, integration.id, event.id, {
          status: result.skippedReason === undefined ? 'delivered' : 'skipped',
          statusCode: result.statusCode ?? null,
          durationMs: Date.now() - startedAt,
          lastError: result.skippedReason ?? null,
          externalObjectType: result.externalObjectType ?? null,
          externalObjectId: result.externalObjectId ?? null,
        });
      } catch (error) {
        const authRejected = error instanceof ConnectorAuthError;
        const requestRejected = error instanceof ConnectorRejectedError;
        const transientFailure = error instanceof ConnectorTransientError || !requestRejected;
        const exhausted = attempt >= maxAttempts;
        const retrying = transientFailure && !authRejected && !exhausted;
        const errorCode = authRejected
          ? 'reauth_required'
          : error instanceof ConnectorTransientError
            ? error.statusCode === 429
              ? 'provider_rate_limited'
              : 'provider_server_error'
            : requestRejected
              ? 'provider_rejected'
              : 'provider_error';
        if (errorCode === 'provider_error') {
          // Not a provider response: log the error class only, never the event payload.
          this.logger.warn(
            `CRM delivery failed outside the provider call (integration ${integration.id}, event ${event.id}): ${error instanceof Error ? error.name : 'unknown'}`,
          );
        }
        await this.deliveries.finishAttempt(workspaceId, integration.id, event.id, {
          status: retrying ? 'retrying' : 'failed',
          statusCode:
            error instanceof ConnectorAuthError ||
            error instanceof ConnectorTransientError ||
            error instanceof ConnectorRejectedError
              ? error.statusCode
              : null,
          durationMs: Date.now() - startedAt,
          lastError: errorCode,
        });
        if (authRejected) {
          await this.integrations.updateById(workspaceId, integration.id, {
            status: 'reauth_required',
            lastError: 'reauth_required',
          });
        }
        if (retrying && retryError === undefined) {
          retryError = error instanceof Error ? error : new Error('CRM provider request failed');
        }
      }
    }
    if (retryError !== undefined) throw retryError;
  }

  private async getConnection(
    workspaceId: WorkspaceId,
    id: string,
  ): Promise<IntegrationConnection> {
    const integration = await this.integrations.getById(workspaceId, id);
    if (integration.status === 'disconnected') throw new AppError('conflict');
    const credential = await this.integrations.getCredential(workspaceId, id);
    if (credential === null) throw new AppError('conflict');
    let parsed = JSON.parse(
      this.secrets.open({
        ciphertext: credential.ciphertext,
        iv: credential.iv,
        tag: credential.tag,
        keyVersion: credential.keyVersion,
      }),
    ) as StoredCredentials;
    const expiresAt =
      parsed.tokenExpiresAt === undefined ? Number.NaN : Date.parse(parsed.tokenExpiresAt);
    if (Number.isFinite(expiresAt) && expiresAt <= Date.now() + 60_000) {
      parsed = await this.refreshCredentials(workspaceId, id, integration.provider);
    }
    return {
      id: integration.id,
      workspaceId: asWorkspaceId(workspaceId),
      provider: integration.provider,
      scopes: integration.scopes,
      externalAccountId: integration.externalAccountId,
      settings: {
        transcriptSharing: integration.transcriptSharing,
        crmContextFields: integration.crmContextFields,
      },
      credentials: parsed,
    };
  }

  private async refreshCredentials(
    workspaceId: WorkspaceId,
    integrationId: string,
    provider: IntegrationConnection['provider'],
  ): Promise<StoredCredentials> {
    return this.ds.transaction(async (manager) => {
      // Refresh tokens may rotate. Serialize per integration, then re-read after acquiring the
      // lock so parallel event jobs reuse the winning worker's new access token.
      await manager.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [integrationId]);
      const row = await this.integrations.getCredential(workspaceId, integrationId, manager);
      if (row === null) throw new AppError('conflict');
      const current = JSON.parse(
        this.secrets.open({
          ciphertext: row.ciphertext,
          iv: row.iv,
          tag: row.tag,
          keyVersion: row.keyVersion,
        }),
      ) as StoredCredentials;
      const currentExpiry =
        current.tokenExpiresAt === undefined ? Number.NaN : Date.parse(current.tokenExpiresAt);
      if (!Number.isFinite(currentExpiry) || currentExpiry > Date.now() + 60_000) return current;
      const refreshed = await this.oauth.refresh(provider, current);
      await this.integrations.updateCredential(
        workspaceId,
        integrationId,
        this.secrets.seal(JSON.stringify(refreshed)),
        manager,
      );
      return refreshed;
    });
  }

  private assertTransition(from: IntegrationStatus, to: IntegrationStatus): void {
    if (!STATUS_TRANSITIONS[from].includes(to)) {
      throw new AppError('conflict', {
        message: `Cannot move an integration from ${from} to ${to}.`,
      });
    }
  }
}
