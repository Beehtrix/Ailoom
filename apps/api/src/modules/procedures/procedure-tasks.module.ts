// SPDX-License-Identifier: AGPL-3.0-only
import { Module } from '@nestjs/common';

import { Clock, SystemClock } from '../../common/clock';
import { ProcedureTasksProcessor } from './procedure-tasks.processor';
import { ProcedureTasksSchedule } from './procedure-tasks.schedule';
import { ProceduresModule } from './procedures.module';

@Module({
  imports: [ProceduresModule],
  providers: [
    ProcedureTasksProcessor,
    ProcedureTasksSchedule,
    { provide: Clock, useClass: SystemClock },
  ],
})
// eslint-disable-next-line @typescript-eslint/no-extraneous-class -- Nest module
export class ProcedureTasksModule {}
