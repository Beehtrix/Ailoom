// SPDX-License-Identifier: AGPL-3.0-only
import { setTimeout as delay } from 'node:timers/promises';

import { z } from 'zod';

const jobSchema = z.object({
  id: z.uuid(),
  workspaceId: z.uuid(),
  connectionId: z.uuid(),
  actionId: z.uuid(),
  actionVersion: z.number().int().positive(),
  url: z.string().max(4_000),
  method: z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']),
  headers: z.record(z.string(), z.string().max(8_192)),
  body: z.record(z.string(), z.unknown()).nullable(),
  timeoutMs: z.number().int().min(500).max(10_000),
  expectJson: z.boolean(),
});

const claimSchema = z.object({ job: jobSchema.nullable() });
const MAX_JSON_RESPONSE_BYTES = 64 * 1024;
const BLOCKED_HEADERS = new Set([
  'connection',
  'content-length',
  'cookie',
  'forwarded',
  'host',
  'keep-alive',
  'proxy-authorization',
  'set-cookie',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
]);

export interface PrivateEgressAgentConfig {
  apiUrl: URL;
  token: string;
  connections: Record<string, string>;
  idlePollMs: number;
}

export function parseAgentConfig(environment: NodeJS.ProcessEnv): PrivateEgressAgentConfig {
  const apiUrlRaw = environment['PRIVATE_EGRESS_API_URL'];
  const token = environment['PRIVATE_EGRESS_TOKEN'];
  const connectionsRaw = environment['PRIVATE_EGRESS_CONNECTIONS_JSON'];
  if (apiUrlRaw === undefined || token === undefined || connectionsRaw === undefined) {
    throw new Error(
      'Set PRIVATE_EGRESS_API_URL, PRIVATE_EGRESS_TOKEN, and PRIVATE_EGRESS_CONNECTIONS_JSON.',
    );
  }
  const apiUrl = new URL(apiUrlRaw);
  if (
    apiUrl.protocol !== 'https:' ||
    apiUrl.username !== '' ||
    apiUrl.password !== '' ||
    apiUrl.pathname !== '/' ||
    apiUrl.search !== '' ||
    apiUrl.hash !== ''
  ) {
    throw new Error('PRIVATE_EGRESS_API_URL must be an HTTPS origin.');
  }
  if (!/^egress_[0-9a-f-]{36}_[A-Za-z0-9_-]{40,}$/i.test(token)) {
    throw new Error('PRIVATE_EGRESS_TOKEN is malformed.');
  }
  let rawConnections: unknown;
  try {
    rawConnections = JSON.parse(connectionsRaw) as unknown;
  } catch {
    throw new Error('PRIVATE_EGRESS_CONNECTIONS_JSON must be a JSON object.');
  }
  const parsed = z.record(z.uuid(), z.string().min(8).max(2_000)).safeParse(rawConnections);
  if (!parsed.success || Object.keys(parsed.data).length === 0) {
    throw new Error('PRIVATE_EGRESS_CONNECTIONS_JSON must map connection IDs to allowed origins.');
  }
  const connections = Object.fromEntries(
    Object.entries(parsed.data).map(([id, origin]) => {
      const url = new URL(origin);
      if (
        (url.protocol !== 'http:' && url.protocol !== 'https:') ||
        url.username !== '' ||
        url.password !== '' ||
        url.pathname !== '/' ||
        url.search !== '' ||
        url.hash !== ''
      ) {
        throw new Error(`Connection ${id} must map to an HTTP or HTTPS origin.`);
      }
      return [id, url.origin];
    }),
  );
  const idlePollMs = Number.parseInt(environment['PRIVATE_EGRESS_IDLE_POLL_MS'] ?? '500', 10);
  if (!Number.isFinite(idlePollMs) || idlePollMs < 100 || idlePollMs > 30_000) {
    throw new Error('PRIVATE_EGRESS_IDLE_POLL_MS must be between 100 and 30000.');
  }
  return {
    apiUrl,
    token,
    connections,
    idlePollMs,
  };
}

function apiEndpoint(base: URL, path: string): URL {
  return new URL(path, base);
}

function headersForJob(headers: Record<string, string>): Headers {
  const result = new Headers();
  for (const [name, value] of Object.entries(headers)) {
    const normalized = name.toLowerCase();
    if (
      BLOCKED_HEADERS.has(normalized) ||
      normalized.startsWith('proxy-') ||
      normalized.startsWith('sec-') ||
      normalized.startsWith('x-forwarded-')
    ) {
      throw new Error('request_failed');
    }
    result.set(name, value);
  }
  return result;
}

async function readJsonBounded(response: Response): Promise<unknown> {
  const length = Number.parseInt(response.headers.get('content-length') ?? '', 10);
  if (Number.isFinite(length) && length > MAX_JSON_RESPONSE_BYTES) {
    await response.body?.cancel().catch(() => undefined);
    throw new Error('response_too_large');
  }
  if (response.body === null) throw new Error('invalid_response');
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    let next = await reader.read();
    while (!next.done) {
      size += next.value.byteLength;
      if (size > MAX_JSON_RESPONSE_BYTES) throw new Error('response_too_large');
      chunks.push(next.value);
      next = await reader.read();
    }
  } finally {
    reader.releaseLock();
  }
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks));
    const parsed: unknown = JSON.parse(text);
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('invalid_response');
    }
    return parsed;
  } catch {
    throw new Error('invalid_response');
  }
}

export async function executeAgentJob(
  config: PrivateEgressAgentConfig,
  rawJob: unknown,
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  const job = jobSchema.parse(rawJob);
  const allowedOrigin = config.connections[job.connectionId];
  if (allowedOrigin === undefined) throw new Error('request_failed');
  const target = new URL(job.url);
  if (
    target.origin !== allowedOrigin ||
    (target.protocol !== 'http:' && target.protocol !== 'https:') ||
    target.username !== '' ||
    target.password !== '' ||
    target.hash !== ''
  ) {
    throw new Error('request_failed');
  }
  const headers = headersForJob(job.headers);
  try {
    const response = await fetchImpl(target, {
      method: job.method,
      headers,
      ...(job.body === null ||
      job.method === 'GET' ||
      (job.method === 'DELETE' && Object.keys(job.body).length === 0)
        ? {}
        : { body: JSON.stringify(job.body) }),
      redirect: 'error',
      signal: AbortSignal.timeout(job.timeoutMs),
    });
    const body = job.expectJson ? await readJsonBounded(response) : null;
    if (!job.expectJson) await response.body?.cancel().catch(() => undefined);
    await postApi(
      config,
      `jobs/${job.id}/complete`,
      { status: response.status, ok: response.ok, body },
      fetchImpl,
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : 'request_failed';
    const code = ['response_too_large', 'invalid_response'].includes(message)
      ? message
      : 'request_failed';
    await postApi(config, `jobs/${job.id}/fail`, { code }, fetchImpl);
  }
}

async function postApi(
  config: PrivateEgressAgentConfig,
  path: string,
  body: unknown,
  fetchImpl: typeof fetch,
): Promise<Response> {
  return fetchImpl(apiEndpoint(config.apiUrl, `/api/v1/private-egress/agent/${path}`), {
    method: 'POST',
    headers: {
      authorization: `Bearer ${config.token}`,
      'content-type': 'application/json',
      accept: 'application/json',
    },
    body: JSON.stringify(body),
    redirect: 'error',
    signal: AbortSignal.timeout(15_000),
  });
}

export async function runPrivateEgressAgent(
  config: PrivateEgressAgentConfig,
  fetchImpl: typeof fetch = fetch,
  signal?: AbortSignal,
): Promise<void> {
  while (!signal?.aborted) {
    try {
      const response = await postApi(config, 'jobs/claim', {}, fetchImpl);
      if (response.status === 401 || response.status === 403) {
        throw new Error('The AiLoom egress token was rejected or revoked.');
      }
      if (!response.ok) throw new Error('AiLoom egress service is unavailable.');
      const data = claimSchema.parse((await response.json()) as unknown);
      if (data.job === null) {
        await delay(config.idlePollMs, undefined, { signal });
      } else {
        await executeAgentJob(config, data.job, fetchImpl);
      }
    } catch (error) {
      if (signal?.aborted) return;
      const message = error instanceof Error ? error.message : 'unknown error';
      process.stderr.write(`Private egress agent: ${message}\n`);
      await delay(Math.max(config.idlePollMs, 1_000), undefined, { signal }).catch(() => undefined);
    }
  }
}

if (require.main === module) {
  runPrivateEgressAgent(parseAgentConfig(process.env)).catch((error: unknown) => {
    const message = error instanceof Error ? error.message : 'could not start';
    process.stderr.write(`Private egress agent: ${message}\n`);
    process.exitCode = 1;
  });
}
