// SPDX-License-Identifier: AGPL-3.0-only
import type { DataSource } from 'typeorm';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { getTestDataSource, resetDatabase } from '../../../test/helpers/db';
import { createUser, createWorkspace } from '../../../test/helpers/factories';
import { sha256Hex } from '../../common/crypto';
import { newId } from '../../common/ids';
import { PrivateEgressRepository } from './private-egress.repository';

let ds: DataSource;
let repository: PrivateEgressRepository;

beforeAll(async () => {
  ds = await getTestDataSource();
  repository = new PrivateEgressRepository(ds);
});

beforeEach(async () => {
  await resetDatabase(ds);
});

async function createFixture(email: string, label: string) {
  const { user } = await createUser({ ds }, { email });
  const workspace = await createWorkspace({ ds }, user, label);
  const agentId = newId();
  await repository.createAgent({
    id: agentId,
    workspaceId: workspace.id,
    name: 'Private API agent',
    tokenHash: sha256Hex(agentId),
    tokenSuffix: '12345678',
  });
  return { workspaceId: workspace.id, agentId };
}

async function createConnection(workspaceId: string, agentId: string) {
  const connection = await repository.createConnection({
    id: newId(),
    workspaceId,
    agentId,
    name: 'Customer API',
    origin: 'https://api.internal.example',
  });
  if (connection === null) throw new Error('Expected the private connection to be created.');
  return connection;
}

function sealed() {
  return {
    ciphertext: Buffer.from('encrypted-request'),
    iv: Buffer.alloc(12, 1),
    tag: Buffer.alloc(16, 2),
    keyVersion: 1,
  };
}

function requestInput(input: {
  id: string;
  workspaceId: string;
  agentId: string;
  connectionId: string;
  isWrite: boolean;
}) {
  return {
    ...input,
    actionId: newId(),
    actionVersion: 1,
    sealed: sealed(),
    timeoutMs: 500,
  };
}

describe('PrivateEgressRepository', () => {
  it('scopes connections and requests to their workspace and agent', async () => {
    const ownerA = await createFixture('egress-a@example.com', 'Egress A');
    const ownerB = await createFixture('egress-b@example.com', 'Egress B');
    const connection = await createConnection(ownerA.workspaceId, ownerA.agentId);
    const requestId = newId();

    await expect(repository.connection(ownerB.workspaceId, connection.id)).resolves.toBeNull();
    await expect(
      repository.createRequest(
        requestInput({
          id: requestId,
          workspaceId: ownerB.workspaceId,
          agentId: ownerB.agentId,
          connectionId: connection.id,
          isWrite: false,
        }),
      ),
    ).resolves.toBe(false);
    await expect(repository.requestResult(ownerB.workspaceId, requestId)).resolves.toBeNull();

    await expect(
      repository.createRequest(
        requestInput({
          id: requestId,
          workspaceId: ownerA.workspaceId,
          agentId: ownerA.agentId,
          connectionId: connection.id,
          isWrite: false,
        }),
      ),
    ).resolves.toBe(true);
    await expect(repository.claimRequest(ownerA.agentId)).resolves.toMatchObject({
      id: requestId,
      workspace_id: ownerA.workspaceId,
      connection_id: connection.id,
      keyVersion: 1,
    });
  });

  it('cancels queued work on disable and never reissues an ambiguous write', async () => {
    const { workspaceId, agentId } = await createFixture(
      'egress-disable@example.com',
      'Egress disable',
    );
    const connection = await createConnection(workspaceId, agentId);
    const pendingId = newId();
    await repository.createRequest(
      requestInput({
        id: pendingId,
        workspaceId,
        agentId,
        connectionId: connection.id,
        isWrite: true,
      }),
    );
    await expect(repository.claimRequest(agentId)).resolves.toMatchObject({ id: pendingId });
    await expect(repository.setConnectionEnabled(workspaceId, connection.id, false)).resolves.toBe(
      true,
    );
    await expect(repository.claimRequest(agentId)).resolves.toBeNull();
    await expect(repository.requestResult(workspaceId, pendingId)).resolves.toMatchObject({
      status: 'failed',
      error_code: 'connection_disabled',
    });

    await repository.setConnectionEnabled(workspaceId, connection.id, true);
    const writeId = newId();
    await repository.createRequest(
      requestInput({
        id: writeId,
        workspaceId,
        agentId,
        connectionId: connection.id,
        isWrite: true,
      }),
    );
    await expect(repository.claimRequest(agentId)).resolves.toMatchObject({ id: writeId });
    await ds.query(
      `UPDATE private_egress_requests SET lease_expires_at = now() - interval '1 second'
        WHERE id = $1`,
      [writeId],
    );
    await expect(repository.claimRequest(agentId)).resolves.toBeNull();

    const readId = newId();
    await repository.createRequest(
      requestInput({
        id: readId,
        workspaceId,
        agentId,
        connectionId: connection.id,
        isWrite: false,
      }),
    );
    await expect(repository.claimRequest(agentId)).resolves.toMatchObject({ id: readId });
    await ds.query(
      `UPDATE private_egress_requests SET lease_expires_at = now() - interval '1 second'
        WHERE id = $1`,
      [readId],
    );
    await expect(repository.claimRequest(agentId)).resolves.toMatchObject({ id: readId });
  });
});
