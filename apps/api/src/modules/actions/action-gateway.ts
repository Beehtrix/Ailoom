// SPDX-License-Identifier: AGPL-3.0-only
import { safeFetch, toolPolicy } from '../../common/safe-fetch';

export interface ActionGateway {
  read(
    url: URL,
    timeoutMs: number,
    headers: Record<string, string>,
  ): Promise<{
    status: number;
    ok: boolean;
    body: unknown;
  }>;
  write(
    url: URL,
    method: string,
    body: Record<string, unknown>,
    timeoutMs: number,
    idempotencyKey: string,
    headers: Record<string, string>,
  ): Promise<number | null>;
}

export const ACTION_GATEWAY = Symbol('ACTION_GATEWAY');

/** Only fixed, admin-reviewed public HTTPS endpoints reach this gateway. */
export class SafeActionGateway implements ActionGateway {
  async read(
    url: URL,
    timeoutMs: number,
    headers: Record<string, string>,
  ): Promise<{ status: number; ok: boolean; body: unknown }> {
    try {
      const response = await safeFetch(
        url,
        { method: 'GET', headers: { accept: 'application/json', ...headers } },
        toolPolicy(url.hostname, timeoutMs),
      );
      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined);
        return { status: response.status, ok: false, body: null };
      }
      try {
        return { status: response.status, ok: true, body: await response.json() };
      } catch {
        return { status: response.status, ok: false, body: null };
      }
    } catch {
      return { status: 0, ok: false, body: null };
    }
  }

  async write(
    url: URL,
    method: string,
    body: Record<string, unknown>,
    timeoutMs: number,
    idempotencyKey: string,
    headers: Record<string, string>,
  ): Promise<number | null> {
    try {
      const response = await safeFetch(
        url,
        {
          method,
          headers: {
            accept: 'application/json',
            'content-type': 'application/json',
            'idempotency-key': idempotencyKey,
            ...headers,
          },
          ...(method === 'DELETE' && Object.keys(body).length === 0
            ? {}
            : { body: JSON.stringify(body) }),
        },
        { ...toolPolicy(url.hostname, timeoutMs), contentTypes: null },
      );
      await response.body?.cancel().catch(() => undefined);
      return response.status;
    } catch {
      // No status means the upstream may have applied the change; the caller must read back.
      return null;
    }
  }
}
