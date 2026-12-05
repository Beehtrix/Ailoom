// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it, vi } from 'vitest';

import { truncateWithRetry } from './db';

describe('truncateWithRetry', () => {
  it('retries a Postgres deadlock and succeeds after worker locks clear', async () => {
    const deadlock = Object.assign(new Error('deadlock detected'), {
      driverError: { code: '40P01' },
    });
    const query = vi.fn().mockRejectedValueOnce(deadlock).mockResolvedValueOnce(undefined);

    await truncateWithRetry({ query } as never, 'TRUNCATE TABLE public.users');

    expect(query).toHaveBeenCalledTimes(2);
  });

  it('does not retry a non-deadlock database failure', async () => {
    const failure = Object.assign(new Error('permission denied'), {
      driverError: { code: '42501' },
    });
    const query = vi.fn().mockRejectedValue(failure);

    await expect(truncateWithRetry({ query } as never, 'TRUNCATE TABLE public.users')).rejects.toBe(
      failure,
    );
    expect(query).toHaveBeenCalledOnce();
  });
});
