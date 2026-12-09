// SPDX-License-Identifier: AGPL-3.0-only
import { Module } from '@nestjs/common';

import { ActiveStreamsModule } from '../../common/active-streams';
import { Clock, SystemClock } from '../../common/clock';
import { AgentAssistModule } from '../agent-assist';
import { BotsModule } from '../bots';
import { UsageModule } from '../usage';
import { MembershipsRepository } from '../workspaces';
import { AgentActionsController } from './agent-actions.controller';
import { AgentActionsService } from './agent-actions.service';
import { AgentOperationsController } from './agent-operations.controller';
import { AgentOperationsProcessor } from './agent-operations.processor';
import { AgentOperationsRepository } from './agent-operations.repository';
import { AgentOperationsSchedule } from './agent-operations.schedule';
import { AgentOperationsService } from './agent-operations.service';
import { AgentReplyEmailProcessor } from './agent-reply-email.processor';
import { ContactDataErasureController } from './contact-data-erasure.controller';
import { ContactDataErasureService } from './contact-data-erasure.service';
import { ContactsRepository } from './contacts.repository';
import { ConversationAutoCloseProcessor } from './conversation-auto-close.processor';
import { ConversationAutoCloseSchedule } from './conversation-auto-close.schedule';
import { ConversationAutoCloseService } from './conversation-auto-close.service';
import { ConversationTagsController } from './conversation-tags.controller';
import { ConversationTagsService } from './conversation-tags.service';
import { ConversationTranscriptEmailProcessor } from './conversation-transcript-email.processor';
import { ConversationsController } from './conversations.controller';
import { ConversationsRepository } from './conversations.repository';
import { ConversationsService } from './conversations.service';
import { CustomerUploadsRepository } from './customer-uploads.repository';
import { CustomerUploadsService } from './customer-uploads.service';
import { HandoffNotifierListener } from './handoff-notifier.listener';
import { InboxQuery } from './inbox.repository';
import { InternalNotesController } from './internal-notes.controller';
import { InternalNotesRepository } from './internal-notes.repository';
import { InternalNotesService } from './internal-notes.service';
import { MessagesRepository } from './messages.repository';
import { VisitorBlocksRepository } from './visitor-blocks.repository';
import { VisitorBlocksService } from './visitor-blocks.service';
import { VisitorPresence } from './visitor-presence';

/** Conversations, their messages and the visitors they belong to (spec §9.4). */
@Module({
  imports: [ActiveStreamsModule, UsageModule, AgentAssistModule, BotsModule],
  controllers: [
    ConversationsController,
    AgentActionsController,
    AgentOperationsController,
    InternalNotesController,
    ConversationTagsController,
    ContactDataErasureController,
  ],
  providers: [
    AgentActionsService,
    AgentOperationsRepository,
    AgentOperationsService,
    AgentOperationsProcessor,
    AgentOperationsSchedule,
    ConversationAutoCloseProcessor,
    ConversationAutoCloseSchedule,
    ConversationAutoCloseService,
    AgentReplyEmailProcessor,
    ConversationTranscriptEmailProcessor,
    HandoffNotifierListener,
    VisitorPresence,
    ConversationsRepository,
    MessagesRepository,
    ContactsRepository,
    ContactDataErasureService,
    InboxQuery,
    InternalNotesRepository,
    InternalNotesService,
    ConversationsService,
    ConversationTagsService,
    CustomerUploadsRepository,
    CustomerUploadsService,
    VisitorBlocksRepository,
    VisitorBlocksService,
    MembershipsRepository,
    { provide: Clock, useClass: SystemClock },
  ],
  exports: [
    AgentActionsService,
    ConversationsRepository,
    MessagesRepository,
    ContactsRepository,
    ConversationsService,
    AgentOperationsService,
    CustomerUploadsService,
    VisitorPresence,
    VisitorBlocksService,
  ],
})
// eslint-disable-next-line @typescript-eslint/no-extraneous-class -- Nest module
export class ConversationsModule {}
