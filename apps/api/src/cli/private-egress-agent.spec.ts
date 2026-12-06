// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it, vi } from 'vitest';

import { executeAgentJob, parseAgentConfig } from './private-egress-agent';

const CONNECTION = '0190b000-0000-7000-8000-000000000008';
const ACTION = '0190b000-0000-7000-8000-000000000009';
const JOB = '0190b000-0000-7000-8000-000000000010';
const WORKSPACE = '0190b000-0000-7000-8000-000000000003';
const TOKEN =
  'egress_0190b000-0000-7000-8000-000000000008_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx';

function config() {
  return parseAgentConfig({
    PRIVATE_EGRESS_API_URL: 'https://support.example.com',
    PRIVATE_EGRESS_TOKEN: TOKEN,
    PRIVATE_EGRESS_CONNECTIONS_JSON: JSON.stringify({
      [CONNECTION]: 'http://support-api.internal:8080',
    }),
  });
}

function job(url = 'http://support-api.internal:8080/orders/update') {
  return {
    id: JOB,
    workspaceId: WORKSPACE,
    connectionId: CONNECTION,
    actionId: ACTION,
    actionVersion: 7,
    url,
    method: 'PATCH',
    headers: { authorization: 'Bearer api-secret', 'content-type': 'application/json' },
    body: { shipping: { address: '10 Example Road' } },
    timeoutMs: 2_000,
    expectJson: false,
  };
}

describe('private egress agent', () => {
  it('requires HTTPS for the AiLoom control plane and validates local origin pins', () => {
    expect(() =>
      parseAgentConfig({
        PRIVATE_EGRESS_API_URL: 'http://support.example.com',
        PRIVATE_EGRESS_TOKEN: TOKEN,
        PRIVATE_EGRESS_CONNECTIONS_JSON: JSON.stringify({
          [CONNECTION]: 'http://support-api.internal:8080',
        }),
      }),
    ).toThrow(/HTTPS/);
    expect(() =>
      parseAgentConfig({
        PRIVATE_EGRESS_API_URL: 'https://support.example.com',
        PRIVATE_EGRESS_TOKEN: TOKEN,
        PRIVATE_EGRESS_CONNECTIONS_JSON: JSON.stringify({
          [CONNECTION]: 'http://support-api.internal:8080/admin',
        }),
      }),
    ).toThrow(/origin/);
    expect(() =>
      parseAgentConfig({
        PRIVATE_EGRESS_API_URL: 'https://support.example.com/prefix',
        PRIVATE_EGRESS_TOKEN: TOKEN,
        PRIVATE_EGRESS_CONNECTIONS_JSON: JSON.stringify({
          [CONNECTION]: 'http://support-api.internal:8080',
        }),
      }),
    ).toThrow(/HTTPS origin/);
  });

  it('sends only an approved origin job and returns a bounded status without logging credentials', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    await executeAgentJob(config(), job(), fetchMock);

    const request = fetchMock.mock.calls[0]?.[1];
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(request).toMatchObject({ method: 'PATCH', redirect: 'error' });
    expect(request?.body).toContain('10 Example Road');
    expect(fetchMock.mock.calls[1]?.[0]).toEqual(
      new URL(
        'https://support.example.com/api/v1/private-egress/agent/jobs/0190b000-0000-7000-8000-000000000010/complete',
      ),
    );
    expect(fetchMock.mock.calls[1]?.[1]?.body).toContain('204');
  });

  it('rejects a URL outside the connection allowlist before making any request', async () => {
    const fetchMock = vi.fn<typeof fetch>();
    await expect(
      executeAgentJob(config(), job('http://169.254.169.254/latest/meta-data'), fetchMock),
    ).rejects.toThrow('request_failed');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('fails closed on oversized response bodies and reports a coarse error code', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response('too large', { status: 200, headers: { 'content-length': '999999' } }),
      )
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    await executeAgentJob(
      { ...config(), connections: { [CONNECTION]: 'http://support-api.internal:8080' } },
      { ...job(), expectJson: true },
      fetchMock,
    );
    expect(fetchMock.mock.calls[1]?.[0]).toEqual(
      new URL(`https://support.example.com/api/v1/private-egress/agent/jobs/${JOB}/fail`),
    );
    expect(fetchMock.mock.calls[1]?.[1]?.body).toContain('response_too_large');
  });
});
