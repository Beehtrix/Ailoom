// SPDX-License-Identifier: AGPL-3.0-only
import { Module } from '@nestjs/common';

import { Clock, SystemClock } from '../../common/clock';
import { AuditModule } from '../audit';
import { ImprovementsController } from './improvements.controller';
import { ImprovementsRepository } from './improvements.repository';
import { ImprovementsService } from './improvements.service';

@Module({
  imports: [AuditModule],
  controllers: [ImprovementsController],
  providers: [
    { provide: Clock, useClass: SystemClock },
    ImprovementsRepository,
    ImprovementsService,
  ],
})
// eslint-disable-next-line @typescript-eslint/no-extraneous-class -- Nest module
export class ImprovementsModule {}
