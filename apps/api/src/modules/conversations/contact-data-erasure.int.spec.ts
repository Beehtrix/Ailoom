// SPDX-License-Identifier: AGPL-3.0-only
import type { DataSource } from 'typeorm';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDataSource, resetDatabase } from '../../../test/helpers/db';
import { createUser, createWorkspace } from '../../../test/helpers/factories';
import { newId } from '../../common/ids';
import type { AuditWriter } from '../../common/ports/audit';
import { MemoryStorage } from '../../common/storage';
import { asWorkspaceId } from '../../db/ids';
import { ContactDataErasureService } from './contact-data-erasure.service';

let ds: DataSource;
let storage: MemoryStorage;
let audit: AuditWriter;
let auditRecord: ReturnType<typeof vi.fn<AuditWriter['record']>>;
let erasure: ContactDataErasureService;

beforeAll(async () => {
  ds = await getTestDataSource();
});

beforeEach(async () => {
  await resetDatabase(ds);
  storage = new MemoryStorage();
  auditRecord = vi.fn(() => Promise.resolve());
  audit = { record: auditRecord };
  erasure = new ContactDataErasureService(ds, storage, audit);
});

async function one(sql: string, params: unknown[]): Promise<string> {
  const rows = await ds.query<{ id: string }[]>(`${sql} RETURNING id`, params);
  const id = rows[0]?.id;
  if (id === undefined) throw new Error(`no row from ${sql}`);
  return id;
}

describe('contact data erasure', () => {
  it('removes profile, history, traces, uploads, CRM links, and outbox payloads for one contact', async () => {
    const { user } = await createUser({ ds }, { email: 'erase@example.com' });
    const workspace = await createWorkspace({ ds }, user, 'Erasure');
    const credential = await one(
      `INSERT INTO provider_credentials (workspace_id, provider, label)
       VALUES ($1, 'mock', 'Erasure fixture')`,
      [workspace.id],
    );
    const bot = await one(
      `INSERT INTO bots (workspace_id, name, public_key, chat_credential_id, chat_model,
                         embedding_credential_id, embedding_model, embedding_dim)
       VALUES ($1, 'Erasure bot', 'pk_erasure_fixture', $2, 'mock:model', $2, 'local:test', 384)`,
      [workspace.id, credential],
    );
    const target = await one(
      `INSERT INTO contacts (workspace_id, email, name, external_id)
       VALUES ($1, 'visitor@example.com', 'Visitor', 'host-visitor')`,
      [workspace.id],
    );
    const survivor = await one(
      `INSERT INTO contacts (workspace_id, email, name)
       VALUES ($1, 'keep@example.com', 'Keep')`,
      [workspace.id],
    );
    const targetConversation = await one(
      `INSERT INTO conversations (workspace_id, bot_id, contact_id) VALUES ($1, $2, $3)`,
      [workspace.id, bot, target],
    );
    const survivorConversation = await one(
      `INSERT INTO conversations (workspace_id, bot_id, contact_id) VALUES ($1, $2, $3)`,
      [workspace.id, bot, survivor],
    );
    const targetMessage = await one(
      `INSERT INTO messages (workspace_id, conversation_id, role, content)
       VALUES ($1, $2, 'visitor', 'private conversation text')`,
      [workspace.id, targetConversation],
    );
    await ds.query(
      `INSERT INTO messages (workspace_id, conversation_id, role, content)
       VALUES ($1, $2, 'visitor', 'survivor conversation text')`,
      [workspace.id, survivorConversation],
    );

    const trace = await one(
      `INSERT INTO generation_traces
         (workspace_id, bot_id, conversation_id, message_id, origin, decision, request_snapshot)
       VALUES ($1, $2, $3, $4, 'widget', 'answered', '{"visitor":"private"}'::jsonb)`,
      [workspace.id, bot, targetConversation, targetMessage],
    );
    const integration = await one(
      `INSERT INTO integrations (workspace_id, provider, name)
       VALUES ($1, 'hubspot', 'HubSpot')`,
      [workspace.id],
    );
    await ds.query(
      `INSERT INTO contact_external_links
         (workspace_id, integration_id, contact_id, object_type, external_object_id, idempotency_key)
       VALUES ($1, $2, $3, 'contact', 'crm-contact-123', 'contact-123')`,
      [workspace.id, integration, target],
    );

    const eventId = newId();
    await ds.query(
      `INSERT INTO integration_events
         (id, workspace_id, type, aggregate_id, idempotency_key, data, occurred_at)
       VALUES ($1, $2, 'contact.updated', $3, 'contact-erasure', $4::jsonb, now())`,
      [
        eventId,
        workspace.id,
        target,
        JSON.stringify({ contactId: target, email: 'visitor@example.com' }),
      ],
    );

    const key = `${workspace.id}/erasure-upload`;
    await storage.put(key, Buffer.from('private upload'));
    const fileId = await one(
      `INSERT INTO files (workspace_id, storage_key, filename, mime_type, size_bytes, sha256)
       VALUES ($1, $2, 'private.txt', 'text/plain', 14, 'hash')`,
      [workspace.id, key],
    );
    await ds.query(
      `INSERT INTO customer_uploads
         (file_id, workspace_id, bot_id, contact_id, conversation_id, sensitive_consent,
          scanned_at, expires_at)
       VALUES ($1, $2, $3, $4, $5, true, now(), now() + interval '1 day')`,
      [fileId, workspace.id, bot, target, targetConversation],
    );

    await erasure.erase(asWorkspaceId(workspace.id), user.id, target);

    for (const table of [
      'contacts',
      'conversations',
      'messages',
      'generation_traces',
      'customer_uploads',
      'contact_external_links',
      'integration_events',
    ]) {
      const rows = await ds.query<{ count: string }[]>(
        `SELECT count(*)::text AS count FROM ${table} WHERE workspace_id = $1`,
        [workspace.id],
      );
      const count = Number(rows[0]?.count ?? 0);
      expect({ table, count }).toEqual({
        table,
        count: table === 'contacts' || table === 'conversations' || table === 'messages' ? 1 : 0,
      });
    }
    expect(await storage.exists(key)).toBe(false);
    expect(await ds.query('SELECT id FROM files WHERE id = $1', [fileId])).toHaveLength(0);
    expect(await ds.query('SELECT id FROM generation_traces WHERE id = $1', [trace])).toHaveLength(
      0,
    );
    expect(auditRecord).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'contact.data_erased',
        targetType: 'contact',
        targetId: target,
        metadata: { conversations: 1, uploads: 1 },
      }),
      expect.anything(),
    );
  });

  it('does not delete another workspace’s contact or files', async () => {
    const { user: owner } = await createUser({ ds }, { email: 'owner@example.com' });
    const { user: otherOwner } = await createUser({ ds }, { email: 'other@example.com' });
    const workspace = await createWorkspace({ ds }, owner, 'Own');
    const otherWorkspace = await createWorkspace({ ds }, otherOwner, 'Other');
    const contact = await one('INSERT INTO contacts (workspace_id) VALUES ($1)', [
      otherWorkspace.id,
    ]);
    const key = `${otherWorkspace.id}/unrelated-upload`;
    await storage.put(key, Buffer.from('keep'));
    await expect(
      erasure.erase(asWorkspaceId(workspace.id), owner.id, contact),
    ).rejects.toMatchObject({ code: 'not_found' });
    expect(await storage.exists(key)).toBe(true);
    expect(auditRecord).not.toHaveBeenCalled();
  });
});
