// SPDX-License-Identifier: AGPL-3.0-only
import type { PinoLogger } from 'nestjs-pino';
import type { DataSource } from 'typeorm';
import { describe, expect, it, vi } from 'vitest';

import type { AppConfig } from '../../common/config';
import { EmailProcessor } from './email.processor';

const followUpData = {
  runId: '00000000-0000-4000-8000-000000000003',
  workspaceId: '00000000-0000-4000-8000-000000000001',
  conversationId: '00000000-0000-4000-8000-000000000002',
  taskName: 'order_status_update',
  followUpNumber: 1,
};

function harness(allowed: boolean) {
  const mailer = { send: vi.fn(() => Promise.resolve()) };
  const logger = {
    setContext: vi.fn(),
    info: vi.fn(),
    error: vi.fn(),
  };
  const dataSource = {
    query: vi.fn(() => Promise.resolve(allowed ? [{ allowed: true }] : [])),
  };
  const processor = new EmailProcessor(
    mailer,
    { publicUrl: new URL('https://support.example.com'), productName: 'AiLoom' } as AppConfig,
    logger as unknown as PinoLogger,
    dataSource as unknown as DataSource,
  );
  return { processor, mailer, logger, dataSource };
}

describe('EmailProcessor procedure follow-up delivery', () => {
  it('suppresses a queued reminder after opt-out or task completion', async () => {
    const h = harness(false);

    await h.processor.handle(
      { template: 'procedure_followup', to: 'verified@example.com', data: followUpData },
      { attempt: 1 } as never,
    );

    expect(h.dataSource.query).toHaveBeenCalledOnce();
    expect(h.mailer.send).not.toHaveBeenCalled();
    expect(h.logger.info).toHaveBeenCalledWith(
      { runId: followUpData.runId },
      'procedure email follow-up suppressed',
    );
  });

  it('delivers a queued reminder only while the verified preference and task are active', async () => {
    const h = harness(true);

    await h.processor.handle(
      { template: 'procedure_followup', to: 'verified@example.com', data: followUpData },
      { attempt: 1 } as never,
    );

    expect(h.mailer.send).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'verified@example.com',
        subject: 'Update on your support task',
      }),
    );
  });
});
