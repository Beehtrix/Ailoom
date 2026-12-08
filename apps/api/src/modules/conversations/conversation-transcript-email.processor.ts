// SPDX-License-Identifier: AGPL-3.0-only
import { Injectable } from '@nestjs/common';
import { z } from 'zod';

import { asWorkspaceId } from '../../db/ids';
import { type JobHandler, JobProcessor } from '../../jobs';
import { EmailService } from '../email';
import { ContactsRepository } from './contacts.repository';
import { CONVERSATION_TRANSCRIPT_EMAIL_JOB } from './conversation-transcript-email.job';
import { ConversationsRepository } from './conversations.repository';
import { InboxQuery } from './inbox.repository';
import { MessagesRepository } from './messages.repository';

const MAX_TRANSCRIPT_MESSAGES = 100;
const MAX_MESSAGE_CHARS = 4_000;
type Payload = z.infer<typeof CONVERSATION_TRANSCRIPT_EMAIL_JOB.schema>;

/** Sends only completed visitor-facing messages; system events and private notes stay private. */
@JobProcessor(CONVERSATION_TRANSCRIPT_EMAIL_JOB)
@Injectable()
export class ConversationTranscriptEmailProcessor implements JobHandler<Payload> {
  constructor(
    private readonly conversations: ConversationsRepository,
    private readonly contacts: ContactsRepository,
    private readonly messages: MessagesRepository,
    private readonly inbox: InboxQuery,
    private readonly email: EmailService,
  ) {}

  async handle(payload: Payload): Promise<void> {
    if (!this.email.isEnabled()) return;
    const workspaceId = asWorkspaceId(payload.workspaceId);
    const conversation = await this.conversations.findById(workspaceId, payload.conversationId);
    if (conversation?.status !== 'closed') return;
    const contact = await this.contacts.findById(workspaceId, conversation.contactId);
    if (contact === null) return;
    const contactEmail = contact.email;
    if (contactEmail === null) return;

    const messages = await this.messages.listTranscriptMessages(
      workspaceId,
      conversation.id,
      MAX_TRANSCRIPT_MESSAGES + 1,
    );
    if (messages.length === 0) return;
    const truncated = messages.length > MAX_TRANSCRIPT_MESSAGES;
    const transcript = (truncated ? messages.slice(-MAX_TRANSCRIPT_MESSAGES) : messages).map(
      (message) => ({
        author:
          message.role === 'visitor'
            ? ('Visitor' as const)
            : message.role === 'ai'
              ? ('Assistant' as const)
              : ('Support agent' as const),
        content:
          message.content.length > MAX_MESSAGE_CHARS
            ? `${message.content.slice(0, MAX_MESSAGE_CHARS - 1)}…`
            : message.content,
        createdAt: message.createdAt.toISOString(),
      }),
    );
    const row = await this.inbox.detail(workspaceId, conversation.id);
    if (row === null) return;

    await this.email.send('conversation_transcript', contactEmail, {
      botName: row.bot_name,
      messages: transcript,
      truncated,
    });
  }
}
