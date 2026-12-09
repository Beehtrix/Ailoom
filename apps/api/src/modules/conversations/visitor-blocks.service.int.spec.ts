// SPDX-License-Identifier: AGPL-3.0-only
import type { DataSource } from 'typeorm';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDataSource, resetDatabase } from '../../../test/helpers/db';
import { createUser, createWorkspace } from '../../../test/helpers/factories';
import { loadConfig } from '../../common/config';
import { asUserId, asWorkspaceId, type UserId, type WorkspaceId } from '../../db/ids';
import { VisitorBlocksRepository } from './visitor-blocks.repository';
import { VisitorBlocksService } from './visitor-blocks.service';

let ds: DataSource;
let repository: VisitorBlocksRepository;
let service: VisitorBlocksService;
const testConfig = loadConfig({
  NODE_ENV: 'test',
  PUBLIC_URL: 'https://support.example.com',
  DATABASE_URL: 'postgres://user:pass@localhost:5432/ailoom',
  AUTH_SECRET: 'a'.repeat(32),
  WIDGET_SECRET: 'w'.repeat(32),
  ENCRYPTION_KEYS: `v2:${'2'.repeat(64)},v1:${'1'.repeat(64)}`,
  LOG_LEVEL: 'error',
});

beforeAll(async () => {
  ds = await getTestDataSource();
  repository = new VisitorBlocksRepository(ds);
  service = new VisitorBlocksService(
    ds,
    repository,
    { record: vi.fn().mockResolvedValue(undefined) } as never,
    testConfig,
  );
});

beforeEach(async () => {
  await resetDatabase(ds);
});

async function one<T>(sql: string, params: unknown[] = []): Promise<T> {
  const rows = await ds.query<T[]>(sql, params);
  const row = rows[0];
  if (row === undefined) throw new Error(`no row from ${sql}`);
  return row;
}

async function seed(): Promise<{
  workspaceId: WorkspaceId;
  actorUserId: UserId;
  contactId: string;
  conversationId: string;
}> {
  const { user } = await createUser({ ds }, { email: 'visitor-blocks@example.com' });
  const workspace = await createWorkspace({ ds }, user, 'Visitor blocks');
  const { id: credentialId } = await one<{ id: string }>(
    `INSERT INTO provider_credentials (workspace_id, provider, label)
     VALUES ($1, 'mock', 'Visitor blocks') RETURNING id`,
    [workspace.id],
  );
  const { id: botId } = await one<{ id: string }>(
    `INSERT INTO bots (workspace_id, name, public_key, chat_credential_id, chat_model,
                       embedding_credential_id, embedding_model, embedding_dim)
     VALUES ($1, 'Support', 'pk_live_visitor_blocks', $2, 'mock-chat', $2,
             'mock-embed', 384) RETURNING id`,
    [workspace.id, credentialId],
  );
  const { id: contactId } = await one<{ id: string }>(
    'INSERT INTO contacts (workspace_id) VALUES ($1) RETURNING id',
    [workspace.id],
  );
  const { id: conversationId } = await one<{ id: string }>(
    `INSERT INTO conversations (workspace_id, bot_id, contact_id, visitor_ip_hash)
     VALUES ($1, $2, $3, $4) RETURNING id`,
    [workspace.id, botId, contactId, service.hashIp('203.0.113.5')],
  );
  return {
    workspaceId: asWorkspaceId(workspace.id),
    actorUserId: asUserId(user.id),
    contactId,
    conversationId,
  };
}

describe('VisitorBlocksService', () => {
  it('blocks and unblocks one visitor identity within its workspace', async () => {
    const { workspaceId, actorUserId, contactId, conversationId } = await seed();

    await service.setFromConversation(workspaceId, conversationId, actorUserId, 'visitor', true);

    await expect(
      service.assertAllowed(workspaceId, contactId, '203.0.113.9'),
    ).rejects.toMatchObject({ code: 'forbidden' });
    await expect(service.assertAllowed(workspaceId, null, '203.0.113.9')).resolves.toBeUndefined();
    await expect(service.statusForConversation(workspaceId, conversationId)).resolves.toMatchObject(
      {
        visitor: true,
        ip: false,
        ipAvailable: true,
      },
    );

    await service.setFromConversation(workspaceId, conversationId, actorUserId, 'visitor', false);
    await expect(
      service.assertAllowed(workspaceId, contactId, '203.0.113.9'),
    ).resolves.toBeUndefined();
  });

  it('blocks an IP workspace-wide using a keyed digest and removes the block on unblock', async () => {
    const { workspaceId, actorUserId, conversationId } = await seed();

    await service.setFromConversation(workspaceId, conversationId, actorUserId, 'ip', true);

    await expect(service.assertAllowed(workspaceId, null, '203.0.113.5')).rejects.toMatchObject({
      code: 'forbidden',
    });
    const [block] = await ds.query<{ ip_hash: string }[]>(
      'SELECT ip_hash FROM visitor_blocks WHERE workspace_id = $1',
      [workspaceId],
    );
    expect(block?.ip_hash).toMatch(/^v2:[0-9a-f]{64}$/u);
    expect(block?.ip_hash).not.toContain('203.0.113.5');

    await service.setFromConversation(workspaceId, conversationId, actorUserId, 'ip', false);
    await expect(service.assertAllowed(workspaceId, null, '203.0.113.5')).resolves.toBeUndefined();
  });

  it('removes a visitor IP block as part of contact erasure', async () => {
    const { workspaceId, actorUserId, contactId, conversationId } = await seed();
    await service.setFromConversation(workspaceId, conversationId, actorUserId, 'ip', true);

    await ds.query('DELETE FROM contacts WHERE workspace_id = $1 AND id = $2', [
      workspaceId,
      contactId,
    ]);

    await expect(service.assertAllowed(workspaceId, null, '203.0.113.5')).resolves.toBeUndefined();
  });
});
