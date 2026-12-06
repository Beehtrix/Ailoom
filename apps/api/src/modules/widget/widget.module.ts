// SPDX-License-Identifier: AGPL-3.0-only
import { Module } from '@nestjs/common';

import { Clock, SystemClock } from '../../common/clock';
import { ActionsModule } from '../actions';
import { ChatModule } from '../chat';
import { ConversationsModule } from '../conversations';
import { ProceduresModule } from '../procedures';
import { UsageModule } from '../usage';
import { ChallengeController } from './challenge.controller';
import { ChallengeService } from './challenge.service';
import { EmailIdentityService } from './email-identity.service';
import { IdentityAssertionService } from './identity-assertion.service';
import { IdentityAssertionsRepository } from './identity-assertions.repository';
import { VisitorIdentityCodesRepository } from './visitor-identity-codes.repository';
import { VisitorTokenService } from './visitor-token.service';
import { WidgetActionsController } from './widget-actions.controller';
import { WidgetContactsController } from './widget-contacts.controller';
import { WidgetConversationsController } from './widget-conversations.controller';
import { WidgetEventsController } from './widget-events.controller';
import { WidgetFeedbackController } from './widget-feedback.controller';
import { WidgetMessagesController } from './widget-messages.controller';
import { WidgetRatingController } from './widget-rating.controller';
import { WidgetSessionsController } from './widget-sessions.controller';
import { WidgetUploadsController } from './widget-uploads.controller';
import { WidgetService } from './widget.service';

/**
 * The widget HTTP surface. `VisitorTokenService` is exported for the visitor guard the HTTP app
 * registers globally. `ChallengeService`/`ChallengeController` issue and verify proof-of-work
 * challenges (Task 5.3); `WidgetService` backs sessions, config and conversations (Task 5.4),
 * and the message/handoff/events controllers of Tasks 5.5–5.7 extend it here.
 */
@Module({
  imports: [ActionsModule, ChatModule, ConversationsModule, ProceduresModule, UsageModule],
  providers: [
    { provide: Clock, useClass: SystemClock },
    VisitorTokenService,
    ChallengeService,
    IdentityAssertionsRepository,
    IdentityAssertionService,
    VisitorIdentityCodesRepository,
    EmailIdentityService,
    WidgetService,
  ],
  controllers: [
    ChallengeController,
    WidgetContactsController,
    WidgetActionsController,
    WidgetSessionsController,
    WidgetConversationsController,
    WidgetMessagesController,
    WidgetFeedbackController,
    WidgetRatingController,
    WidgetEventsController,
    WidgetUploadsController,
  ],
  exports: [VisitorTokenService, ChallengeService, WidgetService],
})
// eslint-disable-next-line @typescript-eslint/no-extraneous-class -- Nest module
export class WidgetModule {}
