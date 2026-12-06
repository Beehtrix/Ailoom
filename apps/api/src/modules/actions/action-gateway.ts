// SPDX-License-Identifier: AGPL-3.0-only
import { safeFetch, toolPolicy } from '../../common/safe-fetch';
import type { PrivateActionRoute } from './private-egress.service';
import type { PrivateEgressService } from './private-egress.service';

export interface ActionGateway {
  read(
    url: URL,
    timeoutMs: number,
    headers: Record<string, string>,
    route?: PrivateActionRoute,
  ): Promise<{
    status: number;
    ok: boolean;
    body: unknown;
  }>;
  write(
    url: URL,
    method: 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    body: Record<string, unknown>,
    timeoutMs: number,
    idempotencyKey: string,
    headers: Record<string, string>,
    route?: PrivateActionRoute,
  ): Promise<number | null>;
}

export const ACTION_GATEWAY = Symbol('ACTION_GATEWAY');

/** Public actions use safe-fetch; private actions use an operator-managed, origin-pinned agent. */
export class SafeActionGateway implements ActionGateway {
  constructor(private readonly privateEgress?: PrivateEgressService) {}

  async read(
    url: URL,
    timeoutMs: number,
    headers: Record<string, string>,
    route?: PrivateActionRoute,
  ): Promise<{ status: number; ok: boolean; body: unknown }> {
    if (route !== undefined) {
      if (this.privateEgress === undefined) return { status: 0, ok: false, body: null };
      return this.privateEgress.request(
        route,
        url,
        'GET',
        { accept: 'application/json', ...headers },
        null,
        timeoutMs,
        true,
      );
    }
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
    method: 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    body: Record<string, unknown>,
    timeoutMs: number,
    idempotencyKey: string,
    headers: Record<string, string>,
    route?: PrivateActionRoute,
  ): Promise<number | null> {
    if (route !== undefined) {
      if (this.privateEgress === undefined) return null;
      const response = await this.privateEgress.request(
        route,
        url,
        method,
        {
          accept: 'application/json',
          'content-type': 'application/json',
          'idempotency-key': idempotencyKey,
          ...headers,
        },
        body,
        timeoutMs,
        false,
      );
      return response.status === 0 ? null : response.status;
    }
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
