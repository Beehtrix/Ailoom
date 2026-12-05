// SPDX-License-Identifier: AGPL-3.0-only
import { Inject, Injectable, type OnApplicationBootstrap } from '@nestjs/common';

import { BOSS_ROLE, type BossRole, PgBossHost } from '../../jobs';
import { PROCEDURE_TASKS_SCHEDULE, PROCESS_PROCEDURE_TASKS_JOB } from './procedure-tasks.job';

@Injectable()
export class ProcedureTasksSchedule implements OnApplicationBootstrap {
  constructor(
    private readonly host: PgBossHost,
    @Inject(BOSS_ROLE) private readonly role: BossRole,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    if (this.role !== 'worker') return;
    await this.host.boss.schedule(PROCESS_PROCEDURE_TASKS_JOB.name, PROCEDURE_TASKS_SCHEDULE, {});
  }
}
