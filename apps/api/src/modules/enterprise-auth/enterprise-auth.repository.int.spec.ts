// SPDX-License-Identifier: AGPL-3.0-only
import type { DataSource } from 'typeorm';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { getTestDataSource, resetDatabase } from '../../../test/helpers/db';
import { createUser, createWorkspace } from '../../../test/helpers/factories';
import { EnterpriseAuthRepository, SamlSqlCacheProvider } from './enterprise-auth.repository';

let ds: DataSource;
let repository: EnterpriseAuthRepository;

beforeAll(async () => {
  ds = await getTestDataSource();
  repository = new EnterpriseAuthRepository(ds);
});

beforeEach(async () => {
  await resetDatabase(ds);
});

describe('enterprise authentication persistence', () => {
  it('consumes OAuth state only once across concurrent callbacks', async () => {
    const { user } = await createUser({ ds }, { email: 'sso-state@example.com' });
    const workspace = await createWorkspace({ ds }, user, 'SSO state');
    const state = 'random-one-time-state';
    await repository.createState({
      state,
      workspaceId: workspace.id,
      provider: 'oidc',
      sealed: {
        ciphertext: Buffer.from('ciphertext'),
        iv: Buffer.alloc(12, 1),
        tag: Buffer.alloc(16, 2),
        keyVersion: 1,
      },
    });

    const attempts = await Promise.all(
      Array.from({ length: 8 }, () => repository.consumeState(state)),
    );

    expect(attempts.filter((value) => value !== null)).toHaveLength(1);
    expect(attempts.find((value) => value !== null)).toMatchObject({
      workspace_id: workspace.id,
      provider: 'oidc',
      state_ciphertext: Buffer.from('ciphertext'),
      state_key_version: 1,
    });
  });

  it('uses shared, scoped SAML cache operations that are atomic under replay', async () => {
    const { user } = await createUser({ ds }, { email: 'sso-cache@example.com' });
    const workspace = await createWorkspace({ ds }, user, 'SAML cache');
    const cache = new SamlSqlCacheProvider(ds, workspace.slug);
    const otherWorkspaceCache = new SamlSqlCacheProvider(ds, 'another-tenant');
    const expiresAt = Date.now() + 60_000;

    const saved = await Promise.all(
      Array.from({ length: 8 }, () =>
        cache.saveIfAbsentAsync('assertion-1', 'verified-assertion', expiresAt),
      ),
    );
    expect(saved.filter(Boolean)).toHaveLength(1);
    expect(await otherWorkspaceCache.saveIfAbsentAsync('assertion-1', 'other', expiresAt)).toBe(
      true,
    );

    const consumed = await Promise.all(
      Array.from({ length: 8 }, () => cache.consumeAsync('assertion-1')),
    );
    expect(consumed.filter((value) => value !== null)).toEqual(['verified-assertion']);
    expect(await cache.getAsync('assertion-1')).toBeNull();
  });

  it('prevents OIDC role sync from changing an owner and limits SCIM deprovisioning to one workspace', async () => {
    const { user: owner } = await createUser({ ds }, { email: 'sso-owner@example.com' });
    const workspace = await createWorkspace({ ds }, owner, 'SSO owner');
    const { user: member } = await createUser({ ds }, { email: 'scim-member@example.com' });
    const secondWorkspace = await createWorkspace({ ds }, member, 'SCIM second workspace');

    await ds.transaction(async (manager) => {
      await repository.saveFederatedIdentity(
        manager,
        workspace.id,
        'https://id.example.com',
        'owner-subject',
        owner.id,
        'agent',
      );
      await repository.saveScimIdentity(
        manager,
        workspace.id,
        'employee-42',
        member.id,
        'admin',
        true,
      );
    });

    const ownerRole = await ds.query<{ role: string }[]>(
      'SELECT role FROM memberships WHERE workspace_id = $1 AND user_id = $2',
      [workspace.id, owner.id],
    );
    expect(ownerRole[0]?.role).toBe('owner');

    await ds.transaction((manager) =>
      repository.deprovisionScimUser(manager, workspace.id, 'employee-42'),
    );

    const remaining = await ds.query<{ workspace_id: string; role: string }[]>(
      'SELECT workspace_id, role FROM memberships WHERE user_id = $1 ORDER BY workspace_id',
      [member.id],
    );
    expect(remaining).toEqual([{ workspace_id: secondWorkspace.id, role: 'owner' }]);
    expect(await repository.scimUser(workspace.id, 'employee-42')).toBeNull();
  });

  it('keeps a SCIM-deactivated IdP identity blocked until SCIM reactivates it', async () => {
    const { user: owner } = await createUser({ ds }, { email: 'sso-block-owner@example.com' });
    const workspace = await createWorkspace({ ds }, owner, 'SSO deprovision block');
    const { user: member } = await createUser({ ds }, { email: 'scim-blocked@example.com' });

    await ds.transaction(async (manager) => {
      await repository.saveScimIdentity(
        manager,
        workspace.id,
        'employee-blocked',
        member.id,
        'agent',
        true,
      );
      expect(
        await repository.saveFederatedIdentity(
          manager,
          workspace.id,
          'https://id.example.com',
          'blocked-subject',
          member.id,
          'agent',
        ),
      ).toBe(true);
    });

    await ds.transaction((manager) =>
      repository.deactivateScimUser(manager, workspace.id, 'employee-blocked'),
    );
    await expect(
      ds.transaction((manager) =>
        repository.saveFederatedIdentity(
          manager,
          workspace.id,
          'https://id.example.com',
          'blocked-subject',
          member.id,
          'agent',
        ),
      ),
    ).resolves.toBe(false);

    await ds.transaction((manager) =>
      repository.activateScimUser(manager, workspace.id, 'employee-blocked'),
    );
    await expect(
      ds.transaction((manager) =>
        repository.saveFederatedIdentity(
          manager,
          workspace.id,
          'https://id.example.com',
          'blocked-subject',
          member.id,
          'agent',
        ),
      ),
    ).resolves.toBe(true);
  });
});
