// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';

import { parseLiveEvent } from './events';

describe('parseLiveEvent', () => {
  it('accepts bounded agent typing events and clear signals', () => {
    expect(
      parseLiveEvent(
        'agent.typing',
        JSON.stringify({ active: true, expiresAt: '2026-12-09T12:00:10.000Z' }),
      ),
    ).toEqual({
      type: 'agent.typing',
      active: true,
      expiresAt: '2026-12-09T12:00:10.000Z',
    });
    expect(
      parseLiveEvent('agent.typing', JSON.stringify({ active: false, expiresAt: null })),
    ).toEqual({
      type: 'agent.typing',
      active: false,
      expiresAt: null,
    });
  });

  it('skips malformed agent typing events', () => {
    expect(
      parseLiveEvent('agent.typing', JSON.stringify({ active: true, expiresAt: 'soon' })),
    ).toBe(null);
  });
});
