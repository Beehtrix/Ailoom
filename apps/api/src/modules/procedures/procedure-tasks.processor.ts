// SPDX-License-Identifier: AGPL-3.0-only
import { Injectable } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';

import { Clock } from '../../common/clock';
import { asWorkspaceId } from '../../db/ids';
import { JobProcessor, type JobHandler } from '../../jobs';
import { EmailService } from '../email';
import { ProcedureRuntimeService } from './procedure-runtime.service';
import { PROCESS_PROCEDURE_TASKS_JOB } from './procedure-tasks.job';
import { ProceduresRepository } from './procedures.repository';

const TASK_BATCH_SIZE = 50;

@Injectable()
@JobProcessor(PROCESS_PROCEDURE_TASKS_JOB)
export class ProcedureTasksProcessor implements JobHandler<Record<string, never>> {
  constructor(
    private readonly repository: ProceduresRepository,
    private readonly runtime: ProcedureRuntimeService,
    private readonly email: EmailService,
    private readonly clock: Clock,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(ProcedureTasksProcessor.name);
  }

  async handle(): Promise<void> {
    await this.repository.escalateExpiredRuns(this.clock.now(), TASK_BATCH_SIZE);
    const events = await this.repository.claimPendingExternalEvents(TASK_BATCH_SIZE);
    for (const event of events) {
      try {
        await this.runtime.resumeExternalEvent(asWorkspaceId(event.workspace_id), event.id);
      } catch (error) {
        this.logger.error(
          { err: error, externalEventId: event.id, runId: event.run_id },
          'procedure external event failed',
        );
        await this.repository.retryOrEscalateExternalEvent(event);
      }
    }
    const staleRuns = await this.repository.claimStaleRunningRuns(TASK_BATCH_SIZE);
    for (const run of staleRuns) {
      try {
        await this.runtime.resumeClaimedRun(run);
      } catch (error) {
        this.logger.error({ err: error, runId: run.id }, 'procedure task resume failed');
        // Leave the run's lease in place; a later tick retries it after the lease expires.
      }
    }
    await this.repository.enqueueDueFollowUps(async (item, manager) => {
      await this.email.send(
        'procedure_followup',
        item.email,
        {
          runId: item.runId,
          workspaceId: item.workspaceId,
          conversationId: item.conversationId,
          taskName: item.taskName,
          followUpNumber: item.followUpNumber,
        },
        { manager },
      );
    });
  }
}
