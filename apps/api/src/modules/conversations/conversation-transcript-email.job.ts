// SPDX-License-Identifier: AGPL-3.0-only
import { z } from 'zod';

import { defineJob } from '../../jobs';

/** Sends a bounded copy of a conversation after an explicit or automatic close. */
export const CONVERSATION_TRANSCRIPT_EMAIL_JOB = defineJob({
  name: 'conversation.transcript_email',
  schema: z.object({
    workspaceId: z.uuid(),
    conversationId: z.uuid(),
  }),
  retryLimit: 3,
  retryBackoff: true,
  concurrency: 2,
});
