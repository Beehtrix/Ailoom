// SPDX-License-Identifier: AGPL-3.0-only
import { Inject, Injectable, Optional, type OnApplicationBootstrap } from '@nestjs/common';

import { BOSS_ROLE, type BossRole, PgBossHost } from '../../jobs';
import {
  CONVERSATION_AUTO_CLOSE_JOB,
  CONVERSATION_AUTO_CLOSE_SCHEDULE,
} from './conversation-auto-close.job';

/** Registers idle conversation closure in worker processes only. */
@Injectable()
export class ConversationAutoCloseSchedule implements OnApplicationBootstrap {
  constructor(
    @Optional() private readonly host?: PgBossHost,
    @Optional() @Inject(BOSS_ROLE) private readonly role?: BossRole,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    const host = this.host;
    if (this.role !== 'worker' || host === undefined) return;
    await host.boss.schedule(
      CONVERSATION_AUTO_CLOSE_JOB.name,
      CONVERSATION_AUTO_CLOSE_SCHEDULE,
      {},
    );
  }
}
