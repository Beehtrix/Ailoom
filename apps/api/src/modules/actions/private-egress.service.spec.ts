// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it, vi } from 'vitest';

import { SecretBox, sha256Hex } from '../../common/crypto';
import type { AuditWriter } from '../../common/ports/audit';
import type { PrivateEgressRepository } from './private-egress.repository';
import { PrivateEgressService } from './private-egress.service';

const WORKSPACE = '0190b000-0000-7000-8000-000000000003';
const ACTOR = '0190b000-0000-7000-8000-000000000006';
const AGENT = '0190b000-0000-7000-8000-000000000007';
const CONNECTION = '0190b000-0000-7000-8000-000000000008';
const ACTION = '0190b000-0000-7000-8000-000000000009';

const key = new SecretBox([{ version: 1, key: Buffer.alloc(32, 7) }]);

function setup() {
  type RequestInput = Parameters<PrivateEgressRepository['createRequest']>[0];
  type RequestResult = Awaited<ReturnType<PrivateEgressRepository['requestResult']>>;
  type AgentCredentials = Awaited<ReturnType<PrivateEgressRepository['agentCredentials']>>;
  type ClaimedRequest = Awaited<ReturnType<PrivateEgressRepository['claimRequest']>>;
  const connection = {
    id: CONNECTION,
    workspace_id: WORKSPACE,
    agent_id: AGENT,
    agent_name: 'private-support-api',
    agent_revoked_at: null,
    agent_last_seen_at: new Date(),
    name: 'Support API',
    origin: 'http://support-api.internal:8080',
    enabled: true,
    created_at: new Date(),
    updated_at: new Date(),
  };
  const repository = {
    createAgent: vi.fn(() => Promise.resolve()),
    rotateAgentToken: vi.fn(() => Promise.resolve(true)),
    revokeAgent: vi.fn(() => Promise.resolve(true)),
    listAgents: vi.fn(() => Promise.resolve([])),
    createConnection: vi.fn(() => Promise.resolve(connection)),
    listConnections: vi.fn(() => Promise.resolve([connection])),
    setConnectionEnabled: vi.fn(() => Promise.resolve(true)),
    connection: vi.fn(() => Promise.resolve(connection)),
    agentCredentials: vi.fn<() => Promise<AgentCredentials>>(() => Promise.resolve(null)),
    heartbeatAgent: vi.fn(() => Promise.resolve()),
    createRequest: vi.fn<(input: RequestInput) => Promise<boolean>>(() => Promise.resolve(true)),
    requestResult: vi.fn<() => Promise<RequestResult>>(() => Promise.resolve(null)),
    expireRequest: vi.fn(() => Promise.resolve()),
    claimRequest: vi.fn<() => Promise<ClaimedRequest>>(() => Promise.resolve(null)),
    completeRequest: vi.fn(() => Promise.resolve(true)),
  };
  const audit = { record: vi.fn(() => Promise.resolve()) } as unknown as AuditWriter;
  return {
    service: new PrivateEgressService(repository as never, key, audit),
    repository,
    connection,
  };
}

describe('PrivateEgressService', () => {
  it('creates a random, one-time agent credential and audits the registration', async () => {
    const { service, repository } = setup();
    const created = await service.createAgent(WORKSPACE, ACTOR, 'Private API');

    expect(created.token).toMatch(new RegExp(`^egress_${created.id}_[A-Za-z0-9_-]{40,}$`));
    expect(repository.createAgent).toHaveBeenCalledWith(
      expect.objectContaining({
        id: created.id,
        workspaceId: WORKSPACE,
        tokenHash: sha256Hex(created.token),
        tokenSuffix: created.token.slice(-8),
      }),
    );
  });

  it('pins a connection to an origin and rejects path-based or credential-bearing targets', async () => {
    const { service, repository } = setup();
    await service.createConnection(WORKSPACE, ACTOR, {
      agentId: AGENT,
      name: 'Support API',
      origin: 'http://support-api.internal:8080/',
    });
    expect(repository.createConnection).toHaveBeenCalledWith(
      expect.objectContaining({ origin: 'http://support-api.internal:8080' }),
    );
    await expect(
      service.createConnection(WORKSPACE, ACTOR, {
        agentId: AGENT,
        name: 'Bad path',
        origin: 'http://support-api.internal:8080/admin',
      }),
    ).rejects.toMatchObject({ code: 'validation_failed' });
    await expect(
      service.createConnection(WORKSPACE, ACTOR, {
        agentId: AGENT,
        name: 'Credentials',
        origin: 'http://user:pass@support-api.internal:8080',
      }),
    ).rejects.toMatchObject({ code: 'validation_failed' });
  });

  it('encrypts and dispatches a version-pinned call only to the connection origin', async () => {
    const { service, repository } = setup();
    const response = key.seal(JSON.stringify({ status: 200, ok: true, body: { eligible: true } }));
    repository.requestResult.mockResolvedValue({
      status: 'complete',
      response_ciphertext: response.ciphertext,
      response_iv: response.iv,
      response_tag: response.tag,
      response_key_version: response.keyVersion,
      error_code: null,
    });

    await expect(
      service.request(
        {
          workspaceId: WORKSPACE,
          connectionId: CONNECTION,
          actionId: ACTION,
          actionVersion: 4,
        },
        new URL('http://support-api.internal:8080/orders/eligible?customer=verified'),
        'GET',
        { authorization: 'Bearer customer-api-token' },
        null,
        5_000,
        true,
      ),
    ).resolves.toEqual({ status: 200, ok: true, body: { eligible: true } });
    expect(repository.createRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: WORKSPACE,
        connectionId: CONNECTION,
        actionId: ACTION,
        actionVersion: 4,
        isWrite: false,
      }),
    );
    const input = repository.createRequest.mock.calls[0]?.[0];
    if (input === undefined) throw new Error('expected the call to be stored');
    expect(key.open(input.sealed)).toContain('customer-api-token');
    await expect(
      service.request(
        { workspaceId: WORKSPACE, connectionId: CONNECTION, actionId: ACTION, actionVersion: 4 },
        new URL('http://other.internal/orders/eligible'),
        'GET',
        {},
        null,
        5_000,
        true,
      ),
    ).rejects.toMatchObject({ code: 'forbidden' });
  });

  it('treats an offline agent as unavailable and returns its claimed pinned job after authentication', async () => {
    const { service, repository, connection } = setup();
    connection.agent_last_seen_at = new Date(Date.now() - 5 * 60_000);
    await expect(
      service.request(
        { workspaceId: WORKSPACE, connectionId: CONNECTION, actionId: ACTION, actionVersion: 4 },
        new URL('http://support-api.internal:8080/orders/eligible'),
        'GET',
        {},
        null,
        5_000,
        true,
      ),
    ).resolves.toEqual({ status: 0, ok: false, body: null });
    expect(repository.createRequest).not.toHaveBeenCalled();

    connection.agent_last_seen_at = new Date();
    const created = await service.createAgent(WORKSPACE, ACTOR, 'Private API');
    repository.agentCredentials.mockResolvedValue({
      id: created.id,
      workspace_id: WORKSPACE,
      token_hash: sha256Hex(created.token),
      revoked_at: null,
    });
    const payload = key.seal(
      JSON.stringify({
        url: 'http://support-api.internal:8080/orders/eligible',
        method: 'GET',
        headers: {},
        body: null,
        timeoutMs: 5_000,
        expectJson: true,
      }),
    );
    repository.claimRequest.mockResolvedValue({
      id: '0190b000-0000-7000-8000-000000000010',
      workspace_id: WORKSPACE,
      connection_id: CONNECTION,
      agent_id: created.id,
      action_id: ACTION,
      action_version: 4,
      ...payload,
    });
    await expect(service.claimJob(`Bearer ${created.token}`)).resolves.toMatchObject({
      connectionId: CONNECTION,
      actionId: ACTION,
      actionVersion: 4,
      method: 'GET',
    });
  });
});
