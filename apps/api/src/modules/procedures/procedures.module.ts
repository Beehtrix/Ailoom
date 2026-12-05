// SPDX-License-Identifier: AGPL-3.0-only
import { Module } from '@nestjs/common';

import { ActionsModule } from '../actions';
import { AuditModule } from '../audit';
import { BotsModule } from '../bots';
import { CredentialsModule } from '../credentials';
import { ToolsModule } from '../tools';
import { ProcedureConversationListener } from './procedure-conversation.listener';
import { ProcedureRuntimeService } from './procedure-runtime.service';
import { ProcedureRunsController, ProceduresController } from './procedures.controller';
import { ProceduresRepository } from './procedures.repository';
import { ProceduresService } from './procedures.service';

@Module({
  imports: [ActionsModule, AuditModule, BotsModule, CredentialsModule, ToolsModule],
  controllers: [ProceduresController, ProcedureRunsController],
  providers: [
    ProceduresRepository,
    ProceduresService,
    ProcedureRuntimeService,
    ProcedureConversationListener,
  ],
  exports: [ProcedureRuntimeService, ProceduresService, ProceduresRepository],
})
// eslint-disable-next-line @typescript-eslint/no-extraneous-class -- Nest module
export class ProceduresModule {}
