// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it, vi } from 'vitest';

import { newId } from '../../common/ids';
import { asWorkspaceId } from '../../db/ids';
import { ProcedureRunsController } from './procedures.controller';

describe('ProcedureRunsController external events', () => {
  it('accepts a validated event and queues it inside the workspace', async () => {
    const runtime = { enqueueExternalEvent: vi.fn(() => Promise.resolve()) };
    const controller = new ProcedureRunsController(runtime as never);
    const workspaceId = newId();
    const input = {
      runId: newId(),
      eventId: 'provider-event-17',
      eventType: 'order.status_changed',
    };

    await expect(controller.externalEvent(workspaceId, input)).resolves.toEqual({ accepted: true });
    expect(runtime.enqueueExternalEvent).toHaveBeenCalledWith({
      workspaceId: asWorkspaceId(workspaceId),
      ...input,
    });
  });

  it('rejects malformed event identifiers and event types', async () => {
    const controller = new ProcedureRunsController({
      enqueueExternalEvent: vi.fn(),
    } as never);

    await expect(
      controller.externalEvent(newId(), {
        runId: newId(),
        eventId: '',
        eventType: 'Order Status!',
      }),
    ).rejects.toMatchObject({ code: 'validation_failed' });
  });
});
