// SPDX-License-Identifier: AGPL-3.0-only
import type { ProviderKind } from '@app/shared';

export function snapshotWithFallback(
  snapshot: unknown,
  fallbackFrom: { provider: ProviderKind; model: string; errorCode: string },
): unknown {
  return snapshot !== null && typeof snapshot === 'object' && !Array.isArray(snapshot)
    ? { ...(snapshot as Record<string, unknown>), fallbackFrom }
    : { providerSnapshot: snapshot, fallbackFrom };
}
