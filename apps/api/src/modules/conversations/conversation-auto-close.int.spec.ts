// SPDX-License-Identifier: AGPL-3.0-only
import type { DataSource } from 'typeorm';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { getTestDataSource, resetDatabase } from '../../../test/helpers/db';
import { createUser, createWorkspace } from '../../../test/helpers/factories';
import { FixedClock } from '../../common/clock';
import { ConversationAutoCloseService } from './conversation-auto-close.service';
import { ConversationsRepository } from './conversations.repository';
import { MessagesRepository } from './messages.repository';

let ds: DataSource;

beforeAll(async () => {
  ds = await getTestDataSource();
});

beforeEach(async () => {
  await resetDatabase(ds);
});

async function idFrom(sql: string, params: unknown[]): Promise<string> {
  const rows = await ds.query<{ id: string }[]>(`${sql} RETURNING id`, params);
  const id = rows[0]?.id;
  if (id === undefined) throw new Error(`no row from ${sql}`);
  return id;
}

describe('conversation auto-close', () => {
  it('closes overdue open conversations once and records a system message', async () => {
    const { user } = await createUser({ ds }, { email: 'auto-close@example.com' });
    const workspace = await createWorkspace({ ds }, user, 'Auto close');
    const credential = await idFrom(
      `INSERT INTO provider_credentials (workspace_id, provider, label)
       VALUES ($1, 'mock', 'Auto-close fixture')`,
      [workspace.id],
    );
    const bot = await idFrom(
      `INSERT INTO bots (workspace_id, name, public_key, chat_credential_id, chat_model,
                         embedding_credential_id, embedding_model, embedding_dim)
       VALUES ($1, 'Auto-close bot', 'pk_auto_close_fixture', $2, 'mock:model', $2, 'local:test', 384)`,
      [workspace.id, credential],
    );
    const contact = await idFrom('INSERT INTO contacts (workspace_id) VALUES ($1)', [workspace.id]);
    await ds.query(
      `UPDATE workspaces
          SET settings = settings || '{"autoCloseAfterHours": 1}'::jsonb
        WHERE id = $1`,
      [workspace.id],
    );

    const now = new Date('2026-03-02T12:00:00.000Z');
    const seedConversation = async (
      status: 'ai' | 'closed' | 'human' | 'needs_human',
      lastMessageAt: Date,
    ): Promise<string> =>
      idFrom(
        `INSERT INTO conversations (workspace_id, bot_id, contact_id, status, last_message_at)
         VALUES ($1, $2, $3, $4, $5)`,
        [workspace.id, bot, contact, status, lastMessageAt],
      );

    const idleAi = await seedConversation('ai', new Date(now.getTime() - 2 * 60 * 60 * 1_000));
    const idleHuman = await seedConversation(
      'human',
      new Date(now.getTime() - 3 * 60 * 60 * 1_000),
    );
    const recent = await seedConversation('needs_human', new Date(now.getTime() - 30 * 60 * 1_000));
    const alreadyClosed = await seedConversation(
      'closed',
      new Date(now.getTime() - 5 * 60 * 60 * 1_000),
    );
    const autoClose = new ConversationAutoCloseService(
      ds,
      new ConversationsRepository(ds),
      new MessagesRepository(ds),
      new FixedClock(now),
    );

    await expect(autoClose.closeDue()).resolves.toBe(2);
    await expect(autoClose.closeDue()).resolves.toBe(0);

    const conversations = await ds.query<
      { id: string; status: string; workflow_version: number }[]
    >(
      `SELECT id, status, workflow_version
         FROM conversations
        WHERE workspace_id = $1
        ORDER BY id`,
      [workspace.id],
    );
    const byId = new Map(conversations.map((row) => [row.id, row]));
    expect(byId.get(idleAi)).toMatchObject({ status: 'closed', workflow_version: 2 });
    expect(byId.get(idleHuman)).toMatchObject({ status: 'closed', workflow_version: 2 });
    expect(byId.get(recent)?.status).toBe('needs_human');
    expect(byId.get(alreadyClosed)?.status).toBe('closed');

    const messages = await ds.query<{ role: string; content: string }[]>(
      `SELECT role, content FROM messages WHERE conversation_id = $1`,
      [idleAi],
    );
    expect(messages).toEqual([
      {
        role: 'system',
        content: 'This conversation was automatically closed after 1 hour without a visitor reply.',
      },
    ]);
  });

  it('does nothing when auto-close is disabled for the workspace', async () => {
    const { user } = await createUser({ ds }, { email: 'auto-close-disabled@example.com' });
    const workspace = await createWorkspace({ ds }, user, 'Auto close disabled');
    const credential = await idFrom(
      `INSERT INTO provider_credentials (workspace_id, provider, label)
       VALUES ($1, 'mock', 'Auto-close disabled fixture')`,
      [workspace.id],
    );
    const bot = await idFrom(
      `INSERT INTO bots (workspace_id, name, public_key, chat_credential_id, chat_model,
                         embedding_credential_id, embedding_model, embedding_dim)
       VALUES ($1, 'Auto-close bot', 'pk_auto_close_disabled', $2, 'mock:model', $2, 'local:test', 384)`,
      [workspace.id, credential],
    );
    const contact = await idFrom('INSERT INTO contacts (workspace_id) VALUES ($1)', [workspace.id]);
    const conversation = await idFrom(
      `INSERT INTO conversations (workspace_id, bot_id, contact_id, status, last_message_at)
       VALUES ($1, $2, $3, 'ai', '2026-03-02T08:00:00Z')`,
      [workspace.id, bot, contact],
    );
    const autoClose = new ConversationAutoCloseService(
      ds,
      new ConversationsRepository(ds),
      new MessagesRepository(ds),
      new FixedClock(new Date('2026-03-02T12:00:00.000Z')),
    );

    await expect(autoClose.closeDue()).resolves.toBe(0);
    const rows = await ds.query<{ status: string }[]>(
      'SELECT status FROM conversations WHERE id = $1',
      [conversation],
    );
    expect(rows[0]?.status).toBe('ai');
  });
});
