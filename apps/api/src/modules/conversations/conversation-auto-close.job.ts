// SPDX-License-Identifier: AGPL-3.0-only
import { z } from 'zod';

import { defineJob } from '../../jobs';

export const CONVERSATION_AUTO_CLOSE_JOB = defineJob({
  name: 'conversation.auto_close_idle',
  schema: z.object({}),
  retryLimit: 3,
  retryBackoff: true,
  concurrency: 1,
});

export const CONVERSATION_AUTO_CLOSE_SCHEDULE = '* * * * *';
