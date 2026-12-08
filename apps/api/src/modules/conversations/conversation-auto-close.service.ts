// SPDX-License-Identifier: AGPL-3.0-only
import { Injectable, Optional } from '@nestjs/common';
import { DataSource } from 'typeorm';

import { Clock } from '../../common/clock';
import { newId } from '../../common/ids';
import { asWorkspaceId } from '../../db/ids';
import { JobsService } from '../../jobs';
import { OutboxService } from '../integrations';
import { notifyWorkspace } from '../realtime';
import { CONVERSATION_TRANSCRIPT_EMAIL_JOB } from './conversation-transcript-email.job';
import { ConversationsRepository } from './conversations.repository';
import { MessagesRepository } from './messages.repository';

const BATCH_SIZE = 100;
const MAX_AUTO_CLOSE_AFTER_HOURS = 720;
const HOUR_MS = 60 * 60 * 1_000;

interface DueConversation {
  id: string;
  workspace_id: string;
  bot_id: string;
  last_message_at: Date;
}

interface WorkspaceSettingsRow {
  settings: Record<string, unknown>;
}

function autoCloseAfterHours(settings: Record<string, unknown>): number {
  const value = settings['autoCloseAfterHours'];
  return typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= 1 &&
    value <= MAX_AUTO_CLOSE_AFTER_HOURS
    ? value
    : 0;
}

/** Closes idle conversations in bounded, locked batches and records the transition in the timeline. */
@Injectable()
export class ConversationAutoCloseService {
  constructor(
    private readonly ds: DataSource,
    private readonly conversations: ConversationsRepository,
    private readonly messages: MessagesRepository,
    private readonly clock: Clock,
    @Optional() private readonly outbox?: OutboxService,
    @Optional() private readonly jobs?: JobsService,
  ) {}

  async closeDue(): Promise<number> {
    let totalClosed = 0;
    for (;;) {
      const { candidates, closed } = await this.closeBatch();
      totalClosed += closed;
      // Settings may change after the candidate query and before we recheck them under lock.
      // Stop when a batch makes no progress so those now-ineligible rows cannot be selected forever.
      if (candidates < BATCH_SIZE || closed === 0) return totalClosed;
    }
  }

  private async closeBatch(): Promise<{ candidates: number; closed: number }> {
    const now = this.clock.now();
    return this.ds.transaction(async (manager) => {
      const due = await manager.query<DueConversation[]>(
        `SELECT c.id, c.workspace_id, c.bot_id, c.last_message_at
           FROM conversations c
           JOIN workspaces w
             ON w.id = c.workspace_id AND w.deleted_at IS NULL
           CROSS JOIN LATERAL (
             SELECT CASE
               WHEN w.settings ->> 'autoCloseAfterHours' ~ '^[0-9]{1,3}$'
                 THEN (w.settings ->> 'autoCloseAfterHours')::int
               ELSE 0
             END AS hours
           ) setting
          WHERE c.status IN ('ai', 'needs_human', 'human')
            AND c.closed_at IS NULL
            AND setting.hours BETWEEN 1 AND $3
            AND c.last_message_at <= $1::timestamptz - setting.hours * INTERVAL '1 hour'
          ORDER BY c.last_message_at ASC, c.id ASC
          LIMIT $2
          FOR UPDATE OF c SKIP LOCKED`,
        [now, BATCH_SIZE, MAX_AUTO_CLOSE_AFTER_HOURS],
      );

      let closed = 0;
      for (const candidate of due) {
        const workspaceId = asWorkspaceId(candidate.workspace_id);
        const currentSettings = await manager.query<WorkspaceSettingsRow[]>(
          `SELECT settings
             FROM workspaces
            WHERE id = $1 AND deleted_at IS NULL
            FOR SHARE`,
          [workspaceId],
        );
        const hours = autoCloseAfterHours(currentSettings[0]?.settings ?? {});
        if (hours === 0) continue;

        const lastActivityAt = new Date(candidate.last_message_at);
        if (lastActivityAt.getTime() + hours * HOUR_MS > now.getTime()) continue;

        const conversation = await this.conversations.updateById(
          workspaceId,
          candidate.id,
          {
            status: 'closed',
            closedAt: now,
            lastMessageAt: now,
            workflowVersion: () => '"workflow_version" + 1',
            lastWorkflowMutationId: newId(),
          },
          manager,
        );
        const hoursText = String(hours);
        const hourUnit = hours === 1 ? 'hour' : 'hours';
        const systemMessage = await this.messages.insert(
          workspaceId,
          {
            conversationId: candidate.id,
            role: 'system',
            content: `This conversation was automatically closed after ${hoursText} ${hourUnit} without a visitor reply.`,
            status: 'complete',
            createdAt: now,
          },
          manager,
        );

        await notifyWorkspace(manager, workspaceId, {
          type: 'message.created',
          conversationId: candidate.id,
          messageId: systemMessage.id,
          role: 'system',
        });
        await notifyWorkspace(manager, workspaceId, {
          type: 'conversation.updated',
          conversationId: candidate.id,
          botId: candidate.bot_id,
          status: conversation.status,
        });

        if (this.outbox !== undefined) {
          await this.outbox.record(
            workspaceId,
            {
              type: 'conversation.updated',
              aggregateId: candidate.id,
              idempotencyKey: `conversation:${candidate.id}:auto-close:${systemMessage.id}`,
              data: { conversationId: candidate.id, botId: candidate.bot_id, status: 'closed' },
            },
            manager,
          );
          await this.outbox.record(
            workspaceId,
            {
              type: 'conversation.closed',
              aggregateId: candidate.id,
              idempotencyKey: `conversation:${candidate.id}:auto-closed:${systemMessage.id}`,
              data: { conversationId: candidate.id, reason: 'auto_close' },
            },
            manager,
          );
        }
        if (this.jobs !== undefined) {
          await this.jobs.enqueue(
            CONVERSATION_TRANSCRIPT_EMAIL_JOB,
            { workspaceId, conversationId: candidate.id },
            {
              manager,
              singletonKey: `conversation-transcript:${candidate.id}`,
            },
          );
        }
        closed += 1;
      }
      return { candidates: due.length, closed };
    });
  }
}
