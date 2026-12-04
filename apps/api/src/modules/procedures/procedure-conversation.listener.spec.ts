// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it, vi } from 'vitest';

import { newId } from '../../common/ids';
import { asConversationId, asUserId, asWorkspaceId } from '../../db/ids';
import { ProcedureConversationListener } from './procedure-conversation.listener';

const event = {
  workspaceId: asWorkspaceId(newId()),
  conversationId: asConversationId(newId()),
  actorUserId: asUserId(newId()),
};

describe('ProcedureConversationListener', () => {
  it('pauses an active task on takeover and resumes it on handback', async () => {
    const run = { id: newId(), status: 'waiting_input' };
    const repository = { findActiveRun: vi.fn(() => Promise.resolve(run)) };
    const runtime = {
      pauseRun: vi.fn(() => Promise.resolve()),
      resumeRun: vi.fn(() => Promise.resolve()),
    };
    const listener = new ProcedureConversationListener(repository as never, runtime as never);

    await listener.pauseForHumanTakeover(event);
    expect(runtime.pauseRun).toHaveBeenCalledWith(event.workspaceId, run.id, event.actorUserId);

    repository.findActiveRun.mockResolvedValue({ ...run, status: 'paused' });
    await listener.resumeAfterHandback(event);
    expect(runtime.resumeRun).toHaveBeenCalledWith(event.workspaceId, run.id, event.actorUserId);
  });

  it('keeps a task paused when its procedure cannot be resumed', async () => {
    const run = { id: newId(), status: 'paused' };
    const repository = { findActiveRun: vi.fn(() => Promise.resolve(run)) };
    const runtime = {
      pauseRun: vi.fn(),
      resumeRun: vi.fn(() => Promise.reject(new Error('procedure disabled'))),
    };
    const listener = new ProcedureConversationListener(repository as never, runtime as never);

    await expect(listener.resumeAfterHandback(event)).resolves.toBeUndefined();
  });
});
