// SPDX-License-Identifier: AGPL-3.0-only
import { Module } from '@nestjs/common';
import { EventEmitterModule } from '@nestjs/event-emitter';

import { ActiveStreamsModule } from '../../common/active-streams';
import { Clock, SystemClock } from '../../common/clock';
import { BotsModule } from '../bots';
import { ConversationsModule } from '../conversations';
import { ProceduresModule } from '../procedures';
import { PromptsModule } from '../prompts';
import { RetrievalModule } from '../retrieval';
import { ToolsModule } from '../tools';
import { TracesModule } from '../traces';
import { UsageModule } from '../usage';
import { AnswerVerifier } from './answer-verifier.service';
import { ChatOrchestrator } from './chat-orchestrator';
import { ChatPersistence } from './chat-persistence.service';
import { PlaygroundController } from './playground.controller';
import { QueryRewriter } from './query-rewriter.service';

/** The chat engine: persistence, decisions and the streaming orchestrator (spec §13, §14). */
@Module({
  imports: [
    EventEmitterModule.forRoot(),
    ActiveStreamsModule,
    BotsModule,
    ConversationsModule,
    PromptsModule,
    ProceduresModule,
    RetrievalModule,
    TracesModule,
    ToolsModule,
    UsageModule,
  ],
  controllers: [PlaygroundController],
  providers: [
    ChatPersistence,
    ChatOrchestrator,
    QueryRewriter,
    AnswerVerifier,
    { provide: Clock, useClass: SystemClock },
  ],
  exports: [ChatPersistence, ChatOrchestrator],
})
// eslint-disable-next-line @typescript-eslint/no-extraneous-class -- Nest module
export class ChatModule {}
