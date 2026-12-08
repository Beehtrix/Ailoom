// SPDX-License-Identifier: AGPL-3.0-only
import { ProviderError } from '../../providers';

/** Normalizes provider SDK failures for traces without exposing provider details to visitors. */
export function providerErrorCode(error: unknown): string {
  return error instanceof ProviderError ? error.code : 'provider_error';
}

/** A disconnect can surface as the caller's signal or as an SDK abort error. */
export function isAbort(signal: AbortSignal, error: unknown): boolean {
  return signal.aborted || (error instanceof ProviderError && error.code === 'aborted');
}
