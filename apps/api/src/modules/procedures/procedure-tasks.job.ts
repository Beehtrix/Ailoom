// SPDX-License-Identifier: AGPL-3.0-only
import { z } from 'zod';

import { defineJob } from '../../jobs';

export const PROCESS_PROCEDURE_TASKS_JOB = defineJob({
  name: 'procedures.process_long_running_tasks',
  schema: z.object({}),
  retryLimit: 3,
  retryBackoff: true,
  concurrency: 1,
});

export const PROCEDURE_TASKS_SCHEDULE = '* * * * *';
