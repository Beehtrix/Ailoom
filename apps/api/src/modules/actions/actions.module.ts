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
import {
  PrivateEgressAdminController,
  PrivateEgressAgentController,
} from './private-egress.controller';
import { PrivateEgressRepository } from './private-egress.repository';
import { PrivateEgressService } from './private-egress.service';

@Module({
  imports: [AuditModule, BotsModule, ConversationsModule, CredentialsModule],
  controllers: [
    ActionsController,
    ActionRunsController,
    WorkspaceActionControlController,
    PrivateEgressAdminController,
    PrivateEgressAgentController,
  ],
  providers: [
    ActionsRepository,
    PrivateEgressRepository,
    PrivateEgressService,
    ActionsService,
    ActionRuntimeService,
    {
      provide: ACTION_GATEWAY,
      inject: [PrivateEgressService],
      useFactory: (privateEgress: PrivateEgressService) => new SafeActionGateway(privateEgress),
    },
  ],
  exports: [ActionsRepository, ActionsService, ActionRuntimeService],
})
// eslint-disable-next-line @typescript-eslint/no-extraneous-class -- Nest module
export class ActionsModule {}
