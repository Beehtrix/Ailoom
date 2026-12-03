// SPDX-License-Identifier: AGPL-3.0-only
import { Module } from '@nestjs/common';

import { AuditModule } from '../audit';
import { BotsModule } from '../bots';
import { ConversationsModule } from '../conversations';
import { CredentialsModule } from '../credentials';
import { ACTION_GATEWAY, SafeActionGateway } from './action-gateway';
import { ActionRuntimeService } from './action-runtime.service';
import {
  ActionRunsController,
  ActionsController,
  WorkspaceActionControlController,
} from './actions.controller';
import { ActionsRepository } from './actions.repository';
import { ActionsService } from './actions.service';

@Module({
  imports: [AuditModule, BotsModule, ConversationsModule, CredentialsModule],
  controllers: [ActionsController, ActionRunsController, WorkspaceActionControlController],
  providers: [
    ActionsRepository,
    ActionsService,
    ActionRuntimeService,
    { provide: ACTION_GATEWAY, useClass: SafeActionGateway },
  ],
  exports: [ActionsRepository, ActionsService, ActionRuntimeService],
})
// eslint-disable-next-line @typescript-eslint/no-extraneous-class -- Nest module
export class ActionsModule {}
