// SPDX-License-Identifier: AGPL-3.0-only
import { createHmac } from 'node:crypto';

import { Inject, Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';

import type { VisitorBlockStatus } from '@app/shared';

import { APP_CONFIG, type AppConfig } from '../../common/config';
import { AppError } from '../../common/errors';
import { isUuid, type UserId, type WorkspaceId } from '../../db/ids';
import { AuditService } from '../audit';
import { VisitorBlocksRepository } from './visitor-blocks.repository';

export type VisitorBlockTarget = 'visitor' | 'ip';

/** Workspace-scoped visitor and IP bans. IP addresses are stored only as keyed digests. */
@Injectable()
export class VisitorBlocksService {
  constructor(
    private readonly ds: DataSource,
    private readonly repository: VisitorBlocksRepository,
    private readonly audit: AuditService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  /** Current digest for a new conversation; raw IP addresses are never persisted. */
  hashIp(ip: string): string | null {
    if (ip === '' || ip === 'unknown') return null;
    const active = this.config.encryptionKeys[0];
    if (active === undefined) throw new Error('At least one IP hashing key must be configured.');
    return `v${String(active.version)}:${createHmac('sha256', active.key).update(ip).digest('hex')}`;
  }

  async assertAllowed(
    workspaceId: WorkspaceId,
    contactId: string | null,
    ip: string,
  ): Promise<void> {
    if (await this.repository.isBlocked(workspaceId, contactId, this.ipHashes(ip))) {
      throw new AppError('forbidden', { message: 'This visitor has been blocked.' });
    }
  }

  async assertContactAllowed(workspaceId: WorkspaceId, contactId: string): Promise<void> {
    if (await this.repository.isBlocked(workspaceId, contactId, [])) {
      throw new AppError('forbidden', { message: 'This visitor has been blocked.' });
    }
  }

  async statusForConversation(
    workspaceId: WorkspaceId,
    conversationId: string,
  ): Promise<VisitorBlockStatus> {
    if (!isUuid(conversationId)) throw new AppError('not_found');
    const status = await this.repository.status(workspaceId, conversationId);
    if (status === null) throw new AppError('not_found');
    return {
      visitor: status.visitor_blocked,
      ip: status.ip_blocked,
      ipAvailable: status.ip_available,
    };
  }

  async setFromConversation(
    workspaceId: WorkspaceId,
    conversationId: string,
    actorUserId: UserId,
    target: VisitorBlockTarget,
    blocked: boolean,
  ): Promise<VisitorBlockStatus> {
    if (!isUuid(conversationId)) throw new AppError('not_found');
    return this.ds.transaction(async (manager) => {
      const row = await this.repository.conversationTarget(workspaceId, conversationId, manager);
      if (row === null) throw new AppError('not_found');

      if (target === 'visitor') {
        if (blocked) {
          await this.repository.blockVisitor(workspaceId, row.contact_id, actorUserId, manager);
        } else {
          await this.repository.unblockVisitor(workspaceId, row.contact_id, manager);
        }
      } else {
        if (row.visitor_ip_hash === null) {
          throw new AppError('validation_failed', {
            details: [{ path: 'target', message: 'This conversation has no visitor IP to block.' }],
          });
        }
        if (blocked) {
          await this.repository.blockIp(
            workspaceId,
            row.visitor_ip_hash,
            row.contact_id,
            actorUserId,
            manager,
          );
        } else {
          await this.repository.unblockIp(workspaceId, row.visitor_ip_hash, manager);
        }
      }

      await this.audit.record(
        {
          workspaceId,
          actorUserId,
          action: blocked ? 'visitor.blocked' : 'visitor.unblocked',
          targetType: 'conversation',
          targetId: conversationId,
          metadata: { target },
        },
        manager,
      );
      const status = await this.repository.status(workspaceId, conversationId, manager);
      if (status === null) throw new AppError('not_found');
      return {
        visitor: status.visitor_blocked,
        ip: status.ip_blocked,
        ipAvailable: status.ip_available,
      };
    });
  }

  private ipHashes(ip: string): string[] {
    return this.config.encryptionKeys.map(
      ({ version, key }) =>
        `v${String(version)}:${createHmac('sha256', key).update(ip).digest('hex')}`,
    );
  }
}
