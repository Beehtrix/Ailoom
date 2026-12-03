// SPDX-License-Identifier: AGPL-3.0-only
import type { DataSource } from 'typeorm';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { getTestDataSource, resetDatabase } from '../../../test/helpers/db';
import { createUser, createWorkspace } from '../../../test/helpers/factories';
import { asContactId, asWorkspaceId } from '../../db/ids';
import { IdentityAssertionsRepository } from './identity-assertions.repository';
import { VisitorIdentityCodesRepository } from './visitor-identity-codes.repository';

const NOW = new Date('2026-12-03T00:00:00.000Z');
const ASSERTION_ID = '0190b000-0000-7000-8000-000000000099';

let ds: DataSource;
let repository: IdentityAssertionsRepository;
let codes: VisitorIdentityCodesRepository;

beforeAll(async () => {
  ds = await getTestDataSource();
  repository = new IdentityAssertionsRepository(ds);
  codes = new VisitorIdentityCodesRepository(ds);
});

beforeEach(async () => {
  await resetDatabase(ds);
});

async function createBot(workspaceId: string, suffix: string): Promise<string> {
  const credentialRows = (await ds.query<{ id: string }[]>(
    `INSERT INTO provider_credentials (workspace_id, provider, label)
     VALUES ($1, 'mock', $2) RETURNING id`,
    [workspaceId, `Identity test ${suffix}`],
  )) as { id: string }[];
  const credentialId = credentialRows[0]?.id;
  if (credentialId === undefined) throw new Error('provider credential was not inserted');

  const botRows = (await ds.query<{ id: string }[]>(
    `INSERT INTO bots (workspace_id, name, public_key, chat_credential_id, chat_model,
                       embedding_credential_id, embedding_model, embedding_dim)
     VALUES ($1, $2, $3, $4, 'mock:model', $4, 'local:test', 384) RETURNING id`,
    [workspaceId, `Identity bot ${suffix}`, `pk_identity_${suffix}`, credentialId],
  )) as { id: string }[];
  const botId = botRows[0]?.id;
  if (botId === undefined) throw new Error('bot was not inserted');
  return botId;
}

async function createContact(workspaceId: string): Promise<string> {
  const rows = (await ds.query<{ id: string }[]>(
    `INSERT INTO contacts (workspace_id) VALUES ($1) RETURNING id`,
    [workspaceId],
  )) as { id: string }[];
  const contactId = rows[0]?.id;
  if (contactId === undefined) throw new Error('contact was not inserted');
  return contactId;
}

describe('IdentityAssertionsRepository', () => {
  it('allows one consumption and rejects replay across concurrent requests', async () => {
    const { user } = await createUser({ ds }, { email: 'identity-once@example.com' });
    const workspace = await createWorkspace({ ds }, user, 'Identity once');
    const botId = await createBot(workspace.id, 'once');

    const attempts = await Promise.all(
      Array.from({ length: 8 }, () =>
        repository.consume(
          asWorkspaceId(workspace.id),
          botId,
          ASSERTION_ID,
          new Date(NOW.getTime() + 120_000),
          NOW,
        ),
      ),
    );

    expect(attempts.filter(Boolean)).toHaveLength(1);
  });

  it('scopes replay protection by bot and workspace', async () => {
    const { user: userA } = await createUser({ ds }, { email: 'identity-scope-a@example.com' });
    const { user: userB } = await createUser({ ds }, { email: 'identity-scope-b@example.com' });
    const workspaceA = await createWorkspace({ ds }, userA, 'Identity scope A');
    const workspaceB = await createWorkspace({ ds }, userB, 'Identity scope B');
    const botA = await createBot(workspaceA.id, 'scope-a');
    const botB = await createBot(workspaceB.id, 'scope-b');
    const expiry = new Date(NOW.getTime() + 120_000);

    await expect(
      repository.consume(asWorkspaceId(workspaceA.id), botA, ASSERTION_ID, expiry, NOW),
    ).resolves.toBe(true);
    await expect(
      repository.consume(asWorkspaceId(workspaceB.id), botB, ASSERTION_ID, expiry, NOW),
    ).resolves.toBe(true);
    await expect(
      repository.consume(asWorkspaceId(workspaceA.id), botA, ASSERTION_ID, expiry, NOW),
    ).resolves.toBe(false);
  });

  it('removes expired assertion ids before accepting a fresh identifier', async () => {
    const { user } = await createUser({ ds }, { email: 'identity-expiry@example.com' });
    const workspace = await createWorkspace({ ds }, user, 'Identity expiry');
    const botId = await createBot(workspace.id, 'expiry');
    const expiredAt = new Date(NOW.getTime() + 1_000);

    await expect(
      repository.consume(asWorkspaceId(workspace.id), botId, ASSERTION_ID, expiredAt, NOW),
    ).resolves.toBe(true);
    await expect(
      repository.consume(
        asWorkspaceId(workspace.id),
        botId,
        ASSERTION_ID,
        new Date(NOW.getTime() + 180_000),
        new Date(NOW.getTime() + 2_000),
      ),
    ).resolves.toBe(true);
  });

  it('binds email codes to one contact, email, bot, expiry and one successful use', async () => {
    const { user } = await createUser({ ds }, { email: 'identity-code@example.com' });
    const workspace = await createWorkspace({ ds }, user, 'Identity code');
    const botId = await createBot(workspace.id, 'code');
    const contactId = await createContact(workspace.id);
    const anotherContactId = await createContact(workspace.id);
    const emailHash = Buffer.alloc(32, 1);
    const codeHash = Buffer.alloc(32, 2);

    await ds.transaction((manager) =>
      codes.issue(manager, {
        workspaceId: asWorkspaceId(workspace.id),
        botId,
        contactId: asContactId(contactId),
        emailHash,
        codeHash,
        expiresAt: new Date(NOW.getTime() + 600_000),
        now: NOW,
      }),
    );

    await expect(
      codes.consume(
        asWorkspaceId(workspace.id),
        botId,
        asContactId(anotherContactId),
        emailHash,
        codeHash,
        NOW,
      ),
    ).resolves.toBe(false);
    await expect(
      codes.consume(
        asWorkspaceId(workspace.id),
        botId,
        asContactId(contactId),
        Buffer.alloc(32, 3),
        codeHash,
        NOW,
      ),
    ).resolves.toBe(false);
    await expect(
      codes.consume(
        asWorkspaceId(workspace.id),
        botId,
        asContactId(contactId),
        emailHash,
        codeHash,
        new Date(NOW.getTime() + 600_001),
      ),
    ).resolves.toBe(false);
    await expect(
      codes.consume(
        asWorkspaceId(workspace.id),
        botId,
        asContactId(contactId),
        emailHash,
        codeHash,
        NOW,
      ),
    ).resolves.toBe(true);
    await expect(
      codes.consume(
        asWorkspaceId(workspace.id),
        botId,
        asContactId(contactId),
        emailHash,
        codeHash,
        NOW,
      ),
    ).resolves.toBe(false);
  });

  it('limits requests per contact and invalid code attempts to five', async () => {
    const { user } = await createUser({ ds }, { email: 'identity-code-limit@example.com' });
    const workspace = await createWorkspace({ ds }, user, 'Identity code limit');
    const botId = await createBot(workspace.id, 'code-limit');
    const contactId = asContactId(await createContact(workspace.id));
    const emailHash = Buffer.alloc(32, 4);
    const codeHash = Buffer.alloc(32, 5);
    let requestIndex = 0;
    const issue = () => {
      const now = new Date(NOW.getTime() + requestIndex++);
      return ds.transaction((manager) =>
        codes.issue(manager, {
          workspaceId: asWorkspaceId(workspace.id),
          botId,
          contactId,
          emailHash,
          codeHash,
          expiresAt: new Date(now.getTime() + 600_000),
          now,
        }),
      );
    };

    await expect(issue()).resolves.toBe(true);
    await expect(issue()).resolves.toBe(true);
    await expect(issue()).resolves.toBe(true);
    await expect(issue()).resolves.toBe(false);
    for (let attempt = 0; attempt < 5; attempt += 1) {
      await codes.consume(
        asWorkspaceId(workspace.id),
        botId,
        contactId,
        emailHash,
        Buffer.alloc(32, 6),
        NOW,
      );
    }
    await expect(
      codes.consume(asWorkspaceId(workspace.id), botId, contactId, emailHash, codeHash, NOW),
    ).resolves.toBe(false);
    const rows = await ds.query<{ attempt_count: number }[]>(
      `SELECT attempt_count FROM visitor_identity_codes WHERE contact_id = $1
        ORDER BY created_at DESC LIMIT 1`,
      [contactId],
    );
    expect(rows[0]?.attempt_count).toBe(5);
  });
});
