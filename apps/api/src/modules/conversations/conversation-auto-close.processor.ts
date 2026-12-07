// SPDX-License-Identifier: AGPL-3.0-only
import { type JobHandler, JobProcessor } from '../../jobs';
import { CONVERSATION_AUTO_CLOSE_JOB } from './conversation-auto-close.job';
import { ConversationAutoCloseService } from './conversation-auto-close.service';

@JobProcessor(CONVERSATION_AUTO_CLOSE_JOB)
export class ConversationAutoCloseProcessor implements JobHandler<Record<string, never>> {
  constructor(private readonly autoClose: ConversationAutoCloseService) {}

  async handle(): Promise<void> {
    await this.autoClose.closeDue();
  }
}
