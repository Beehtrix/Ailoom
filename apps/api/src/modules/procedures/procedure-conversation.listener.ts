// SPDX-License-Identifier: AGPL-3.0-only
import { Injectable } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';

import type { ConversationId, UserId, WorkspaceId } from '../../db/ids';
import { ProcedureRuntimeService } from './procedure-runtime.service';
import { ProceduresRepository } from './procedures.repository';

interface ConversationWorkflowEvent {
  workspaceId: WorkspaceId;
  conversationId: ConversationId;
  actorUserId: UserId;
}

@Injectable()
export class ProcedureConversationListener {
  constructor(
    private readonly repository: ProceduresRepository,
    private readonly runtime: ProcedureRuntimeService,
  ) {}

  @OnEvent('conversation.taken_over')
  async pauseForHumanTakeover(event: ConversationWorkflowEvent): Promise<void> {
    const run = await this.repository.findActiveRun(event.workspaceId, event.conversationId);
    if (run === null || run.status === 'paused') return;
    await this.runtime.pauseRun(event.workspaceId, run.id, event.actorUserId);
  }

  @OnEvent('conversation.handed_back')
  async resumeAfterHandback(event: ConversationWorkflowEvent): Promise<void> {
    const run = await this.repository.findActiveRun(event.workspaceId, event.conversationId);
    if (run?.status !== 'paused') return;
    try {
      await this.runtime.resumeRun(event.workspaceId, run.id, event.actorUserId);
    } catch {
      // A disabled or archived procedure stays paused after handback.
    }
  }
}
