// SPDX-License-Identifier: AGPL-3.0-only
import { z } from 'zod';

import type { RenderedEmail, TemplateContext } from './layout';
import { emailDocument, html } from './layout';

const transcriptMessageSchema = z.object({
  author: z.enum(['Visitor', 'Assistant', 'Support agent']),
  content: z.string().min(1).max(4_000),
  createdAt: z.string(),
});

export const conversationTranscriptDataSchema = z.object({
  botName: z.string().min(1).max(200),
  messages: z.array(transcriptMessageSchema).min(1).max(100),
  truncated: z.boolean(),
});

export type ConversationTranscriptData = z.infer<typeof conversationTranscriptDataSchema>;

export function renderConversationTranscript(
  data: ConversationTranscriptData,
  ctx: TemplateContext,
): RenderedEmail {
  const intro = `Here is a copy of your conversation with ${data.botName}.`;
  const notice = data.truncated
    ? 'This email contains the latest 100 messages. Earlier messages were left out to keep the email manageable.'
    : '';
  const body = [
    html`<p>${intro}</p>`,
    ...(notice === '' ? [] : [html`<p>${notice}</p>`]),
    ...data.messages.map(
      (message) =>
        html`<p><strong>${message.author} — ${message.createdAt}</strong></p>
          <p style="white-space:pre-wrap">${message.content}</p>`,
    ),
  ].join('');
  return {
    subject: `Your conversation with ${data.botName}`,
    text: [
      intro,
      '',
      ...data.messages.flatMap((message) => [
        `${message.author} — ${message.createdAt}`,
        message.content,
        '',
      ]),
      ...(notice === '' ? [] : [notice]),
    ].join('\n'),
    html: emailDocument(ctx, 'Conversation transcript', body),
  };
}
