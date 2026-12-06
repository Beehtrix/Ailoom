// SPDX-License-Identifier: AGPL-3.0-only
import { Injectable } from '@nestjs/common';
import { DataSource, type EntityManager } from 'typeorm';

import type { Role } from '@app/shared';

import { sha256Hex } from '../../common/crypto';

/** PostgreSQL query runners return DELETE's rows as the first item; SELECT returns rows directly. */
function returnedRows<T>(result: unknown): T[] {
  if (!Array.isArray(result)) return [];
  const first: unknown = result[0];
  return Array.isArray(first) ? (first as T[]) : (result as T[]);
}

export interface SsoConfigRow {
  workspace_id: string;
  workspace_slug: string;
  provider: 'oidc' | 'saml';
  enabled: boolean;
  config_ciphertext: Buffer;
  config_iv: Buffer;
  config_tag: Buffer;
  config_key_version: number;
  role_mapping: Record<string, 'admin' | 'agent'>;
}

export interface AuthStateRow {
  workspace_id: string;
  provider: 'oidc' | 'saml';
  state_ciphertext: Buffer;
  state_iv: Buffer;
  state_tag: Buffer;
  state_key_version: number;
}

@Injectable()
export class EnterpriseAuthRepository {
  constructor(private readonly ds: DataSource) {}

  async ssoForWorkspace(workspaceId: string): Promise<SsoConfigRow | null> {
    const rows = await this.ds.query<SsoConfigRow[]>(
      `SELECT c.workspace_id, w.slug AS workspace_slug, c.provider, c.enabled,
              c.config_ciphertext, c.config_iv, c.config_tag, c.config_key_version,
              c.role_mapping
         FROM workspace_sso_config c
         JOIN workspaces w ON w.id = c.workspace_id AND w.deleted_at IS NULL
        WHERE c.workspace_id = $1`,
      [workspaceId],
    );
    return rows[0] ?? null;
  }

  async ssoForSlug(slug: string, enabledOnly = true): Promise<SsoConfigRow | null> {
    const rows = await this.ds.query<SsoConfigRow[]>(
      `SELECT c.workspace_id, w.slug AS workspace_slug, c.provider, c.enabled,
              c.config_ciphertext, c.config_iv, c.config_tag, c.config_key_version,
              c.role_mapping
         FROM workspace_sso_config c
         JOIN workspaces w ON w.id = c.workspace_id AND w.deleted_at IS NULL
        WHERE w.slug = $1 AND ($2::boolean = false OR c.enabled)`,
      [slug, enabledOnly],
    );
    return rows[0] ?? null;
  }

  async saveSso(input: {
    workspaceId: string;
    provider: 'oidc' | 'saml';
    enabled: boolean;
    sealed: { ciphertext: Buffer; iv: Buffer; tag: Buffer; keyVersion: number };
    roleMapping: Record<string, 'agent' | 'admin'>;
  }): Promise<void> {
    await this.ds.query(
      `INSERT INTO workspace_sso_config
         (workspace_id, provider, enabled, config_ciphertext, config_iv, config_tag,
          config_key_version, role_mapping, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, now())
       ON CONFLICT (workspace_id) DO UPDATE SET
         provider = EXCLUDED.provider,
         enabled = EXCLUDED.enabled,
         config_ciphertext = EXCLUDED.config_ciphertext,
         config_iv = EXCLUDED.config_iv,
         config_tag = EXCLUDED.config_tag,
         config_key_version = EXCLUDED.config_key_version,
         role_mapping = EXCLUDED.role_mapping,
         updated_at = now()`,
      [
        input.workspaceId,
        input.provider,
        input.enabled,
        input.sealed.ciphertext,
        input.sealed.iv,
        input.sealed.tag,
        input.sealed.keyVersion,
        JSON.stringify(input.roleMapping),
      ],
    );
  }

  async createState(input: {
    state: string;
    workspaceId: string;
    provider: 'oidc' | 'saml';
    sealed: { ciphertext: Buffer; iv: Buffer; tag: Buffer; keyVersion: number };
  }): Promise<void> {
    await this.ds.query('DELETE FROM sso_auth_states WHERE expires_at <= now()');
    await this.ds.query(
      `INSERT INTO sso_auth_states
         (state_hash, workspace_id, provider, state_ciphertext, state_iv, state_tag,
          state_key_version, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, now() + interval '10 minutes')`,
      [
        sha256Hex(input.state),
        input.workspaceId,
        input.provider,
        input.sealed.ciphertext,
        input.sealed.iv,
        input.sealed.tag,
        input.sealed.keyVersion,
      ],
    );
  }

  /** State is consumed in one statement so concurrent callback replays cannot both succeed. */
  async consumeState(state: string): Promise<AuthStateRow | null> {
    const result: unknown = await this.ds.query(
      `DELETE FROM sso_auth_states
        WHERE state_hash = $1 AND expires_at > now()
        RETURNING workspace_id, provider, state_ciphertext, state_iv, state_tag, state_key_version`,
      [sha256Hex(state)],
    );
    return returnedRows<AuthStateRow>(result)[0] ?? null;
  }

  async scimTokenHash(workspaceId: string): Promise<string | null> {
    const rows = await this.ds.query<{ token_hash: string }[]>(
      'SELECT token_hash FROM workspace_scim_credentials WHERE workspace_id = $1',
      [workspaceId],
    );
    return rows[0]?.token_hash ?? null;
  }

  async saveScimToken(workspaceId: string, token: string): Promise<void> {
    await this.ds.query(
      `INSERT INTO workspace_scim_credentials (workspace_id, token_hash, token_suffix)
       VALUES ($1, $2, right($3, 8))
       ON CONFLICT (workspace_id) DO UPDATE SET
         token_hash = EXCLUDED.token_hash,
         token_suffix = EXCLUDED.token_suffix,
         rotated_at = now()`,
      [workspaceId, sha256Hex(token), token],
    );
  }

  async scimStatus(workspaceId: string): Promise<{ configured: boolean; suffix: string | null }> {
    const rows = await this.ds.query<{ token_suffix: string }[]>(
      'SELECT token_suffix FROM workspace_scim_credentials WHERE workspace_id = $1',
      [workspaceId],
    );
    return { configured: rows.length > 0, suffix: rows[0]?.token_suffix ?? null };
  }

  async findFederatedUser(
    workspaceId: string,
    issuer: string,
    subject: string,
  ): Promise<string | null> {
    const rows = await this.ds.query<{ user_id: string }[]>(
      `SELECT user_id FROM sso_identities
        WHERE workspace_id = $1 AND issuer = $2 AND subject = $3`,
      [workspaceId, issuer, subject],
    );
    return rows[0]?.user_id ?? null;
  }

  async assertFederatedIdentityAllowed(
    manager: EntityManager,
    workspaceId: string,
    issuer: string,
    subject: string,
  ): Promise<boolean> {
    const rows = await manager.query<{ user_id: string }[]>(
      `SELECT user_id FROM sso_blocked_identities
        WHERE workspace_id = $1 AND issuer = $2 AND subject = $3
        FOR UPDATE`,
      [workspaceId, issuer, subject],
    );
    return rows.length === 0;
  }

  async saveFederatedIdentity(
    manager: EntityManager,
    workspaceId: string,
    issuer: string,
    subject: string,
    userId: string,
    role: Exclude<Role, 'owner'>,
  ): Promise<boolean> {
    // Serialize first login against SCIM deprovisioning. The user lock is shared by both
    // operations, so an identity cannot be re-created after a SCIM block commits.
    await manager.query('SELECT id FROM users WHERE id = $1 FOR UPDATE', [userId]);
    if (!(await this.assertFederatedIdentityAllowed(manager, workspaceId, issuer, subject)))
      return false;
    await manager.query(
      `INSERT INTO sso_identities (workspace_id, issuer, subject, user_id)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (workspace_id, issuer, subject) DO UPDATE SET user_id = EXCLUDED.user_id`,
      [workspaceId, issuer, subject, userId],
    );
    // Owner is assigned only through AiLoom's ownership flow and cannot be granted or removed
    // by an IdP claim. Postgres remains the authority used by AccessGuard on every request.
    await manager.query(
      `INSERT INTO memberships (workspace_id, user_id, role)
       VALUES ($1, $2, $3)
       ON CONFLICT (workspace_id, user_id) DO UPDATE SET
         role = CASE WHEN memberships.role = 'owner' THEN 'owner' ELSE EXCLUDED.role END`,
      [workspaceId, userId, role],
    );
    return true;
  }

  async findScimUser(workspaceId: string, externalId: string): Promise<string | null> {
    const rows = await this.ds.query<{ user_id: string }[]>(
      'SELECT user_id FROM scim_identities WHERE workspace_id = $1 AND external_id = $2',
      [workspaceId, externalId],
    );
    return rows[0]?.user_id ?? null;
  }

  async listScimUsers(
    workspaceId: string,
    options: { limit: number; offset: number },
  ): Promise<{
    rows: {
      external_id: string;
      user_id: string;
      email: string;
      name: string | null;
      active: boolean;
      role: 'agent' | 'admin';
    }[];
    totalResults: number;
  }> {
    const countRows = await this.ds.query<{ count: string }[]>(
      'SELECT count(*)::text AS count FROM scim_identities WHERE workspace_id = $1',
      [workspaceId],
    );
    const rows = await this.ds.query<
      {
        external_id: string;
        user_id: string;
        email: string;
        name: string | null;
        active: boolean;
        role: 'agent' | 'admin';
      }[]
    >(
      `SELECT si.external_id, u.id AS user_id, u.email, u.name, si.role,
              (m.user_id IS NOT NULL) AS active
         FROM scim_identities si
         JOIN users u ON u.id = si.user_id
         LEFT JOIN memberships m ON m.workspace_id = si.workspace_id AND m.user_id = si.user_id
        WHERE si.workspace_id = $1 ORDER BY lower(u.email)
        LIMIT $2 OFFSET $3`,
      [workspaceId, options.limit, options.offset],
    );
    return { rows, totalResults: Number.parseInt(countRows[0]?.count ?? '0', 10) };
  }

  async saveScimIdentity(
    manager: EntityManager,
    workspaceId: string,
    externalId: string,
    userId: string,
    role: Exclude<Role, 'owner'>,
    active: boolean,
  ): Promise<void> {
    await manager.query('SELECT id FROM users WHERE id = $1 FOR UPDATE', [userId]);
    await manager.query(
      `INSERT INTO scim_identities (workspace_id, external_id, user_id, role)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (workspace_id, external_id) DO UPDATE SET
         user_id = EXCLUDED.user_id, role = EXCLUDED.role`,
      [workspaceId, externalId, userId, role],
    );
    if (active) {
      await manager.query(
        'DELETE FROM sso_blocked_identities WHERE workspace_id = $1 AND user_id = $2',
        [workspaceId, userId],
      );
      await manager.query(
        `INSERT INTO memberships (workspace_id, user_id, role)
         VALUES ($1, $2, $3)
         ON CONFLICT (workspace_id, user_id) DO UPDATE SET
           role = CASE WHEN memberships.role = 'owner' THEN 'owner' ELSE EXCLUDED.role END`,
        [workspaceId, userId, role],
      );
    } else {
      await this.blockFederatedIdentities(manager, workspaceId, userId);
      await manager.query('DELETE FROM sso_identities WHERE workspace_id = $1 AND user_id = $2', [
        workspaceId,
        userId,
      ]);
    }
  }

  async updateScimProfile(
    manager: EntityManager,
    workspaceId: string,
    externalId: string,
    email: string,
    name: string | null,
    role: Exclude<Role, 'owner'>,
    active: boolean,
  ): Promise<string | null> {
    const userId = await this.findScimUser(workspaceId, externalId);
    if (userId === null) return null;
    await manager.query('SELECT id FROM users WHERE id = $1 FOR UPDATE', [userId]);
    await manager.query(
      'UPDATE users SET email = $2, name = $3, updated_at = now() WHERE id = $1',
      [userId, email, name],
    );
    await manager.query(
      'UPDATE scim_identities SET role = $3 WHERE workspace_id = $1 AND external_id = $2',
      [workspaceId, externalId, role],
    );
    if (active) {
      await manager.query(
        'DELETE FROM sso_blocked_identities WHERE workspace_id = $1 AND user_id = $2',
        [workspaceId, userId],
      );
      await manager.query(
        `INSERT INTO memberships (workspace_id, user_id, role)
         VALUES ($1, $2, $3)
         ON CONFLICT (workspace_id, user_id) DO UPDATE SET
           role = CASE WHEN memberships.role = 'owner' THEN 'owner' ELSE EXCLUDED.role END`,
        [workspaceId, userId, role],
      );
    } else {
      await this.blockFederatedIdentities(manager, workspaceId, userId);
      await manager.query('DELETE FROM sso_identities WHERE workspace_id = $1 AND user_id = $2', [
        workspaceId,
        userId,
      ]);
      await manager.query('DELETE FROM memberships WHERE workspace_id = $1 AND user_id = $2', [
        workspaceId,
        userId,
      ]);
    }
    return userId;
  }

  async deprovisionScimUser(
    manager: EntityManager,
    workspaceId: string,
    externalId: string,
  ): Promise<string | null> {
    const userId = await this.findScimUser(workspaceId, externalId);
    if (userId === null) return null;
    await manager.query('SELECT id FROM users WHERE id = $1 FOR UPDATE', [userId]);
    await this.blockFederatedIdentities(manager, workspaceId, userId);
    await manager.query('DELETE FROM memberships WHERE workspace_id = $1 AND user_id = $2', [
      workspaceId,
      userId,
    ]);
    await manager.query('DELETE FROM sso_identities WHERE workspace_id = $1 AND user_id = $2', [
      workspaceId,
      userId,
    ]);
    await manager.query(
      'DELETE FROM scim_identities WHERE workspace_id = $1 AND external_id = $2',
      [workspaceId, externalId],
    );
    return userId;
  }

  async deactivateScimUser(
    manager: EntityManager,
    workspaceId: string,
    externalId: string,
  ): Promise<string | null> {
    const userId = await this.findScimUser(workspaceId, externalId);
    if (userId === null) return null;
    await manager.query('SELECT id FROM users WHERE id = $1 FOR UPDATE', [userId]);
    await this.blockFederatedIdentities(manager, workspaceId, userId);
    await manager.query('DELETE FROM sso_identities WHERE workspace_id = $1 AND user_id = $2', [
      workspaceId,
      userId,
    ]);
    await manager.query('DELETE FROM memberships WHERE workspace_id = $1 AND user_id = $2', [
      workspaceId,
      userId,
    ]);
    return userId;
  }

  async activateScimUser(
    manager: EntityManager,
    workspaceId: string,
    externalId: string,
  ): Promise<string | null> {
    const userId = await this.findScimUser(workspaceId, externalId);
    if (userId === null) return null;
    await manager.query('SELECT id FROM users WHERE id = $1 FOR UPDATE', [userId]);
    await manager.query(
      'DELETE FROM sso_blocked_identities WHERE workspace_id = $1 AND user_id = $2',
      [workspaceId, userId],
    );
    await manager.query(
      `INSERT INTO memberships (workspace_id, user_id, role)
       SELECT $1, si.user_id, si.role::role FROM scim_identities si
        WHERE si.workspace_id = $1 AND si.external_id = $2
       ON CONFLICT (workspace_id, user_id) DO UPDATE SET
         role = CASE WHEN memberships.role = 'owner' THEN 'owner' ELSE EXCLUDED.role END`,
      [workspaceId, externalId],
    );
    return userId;
  }

  private async blockFederatedIdentities(
    manager: EntityManager,
    workspaceId: string,
    userId: string,
  ): Promise<void> {
    await manager.query(
      `INSERT INTO sso_blocked_identities (workspace_id, issuer, subject, user_id)
       SELECT workspace_id, issuer, subject, user_id FROM sso_identities
        WHERE workspace_id = $1 AND user_id = $2
       ON CONFLICT (workspace_id, issuer, subject) DO UPDATE SET
         user_id = EXCLUDED.user_id, blocked_at = now()`,
      [workspaceId, userId],
    );
  }

  async scimUser(workspaceId: string, externalId: string) {
    const rows = await this.ds.query<
      {
        external_id: string;
        user_id: string;
        email: string;
        name: string | null;
        active: boolean;
        role: 'agent' | 'admin';
      }[]
    >(
      `SELECT si.external_id, u.id AS user_id, u.email, u.name, si.role,
              (m.user_id IS NOT NULL) AS active
         FROM scim_identities si
         JOIN users u ON u.id = si.user_id
         LEFT JOIN memberships m ON m.workspace_id = si.workspace_id AND m.user_id = si.user_id
        WHERE si.workspace_id = $1 AND si.external_id = $2`,
      [workspaceId, externalId],
    );
    return rows[0] ?? null;
  }
}

/** Durable SQL cache for Node-SAML request IDs and assertion IDs. */
export class SamlSqlCacheProvider {
  constructor(
    private readonly ds: DataSource,
    private readonly scope: string,
  ) {}

  async saveAsync(
    key: string,
    value: string,
  ): Promise<{ value: string; createdAt: number } | null> {
    const rows = await this.ds.query<{ created_at: Date }[]>(
      `INSERT INTO sso_saml_cache (cache_key, cache_value, expires_at)
       VALUES ($1, $2, now() + interval '8 hours')
       ON CONFLICT (cache_key) DO UPDATE SET
         cache_value = EXCLUDED.cache_value, expires_at = EXCLUDED.expires_at
       RETURNING now() AS created_at`,
      [this.scoped(key), value],
    );
    const createdAt = rows[0]?.created_at;
    return createdAt === undefined ? null : { value, createdAt: createdAt.getTime() };
  }

  async getAsync(key: string): Promise<string | null> {
    const rows = await this.ds.query<{ cache_value: string }[]>(
      'SELECT cache_value FROM sso_saml_cache WHERE cache_key = $1 AND expires_at > now()',
      [this.scoped(key)],
    );
    return rows[0]?.cache_value ?? null;
  }

  async removeAsync(key: string | null): Promise<string | null> {
    if (key === null) return null;
    const result: unknown = await this.ds.query(
      'DELETE FROM sso_saml_cache WHERE cache_key = $1 AND expires_at > now() RETURNING cache_value',
      [this.scoped(key)],
    );
    return returnedRows<{ cache_value: string }>(result)[0]?.cache_value ?? null;
  }

  /** Atomic consume makes concurrent copies of one SAML response mutually exclusive. */
  async consumeAsync(key: string): Promise<string | null> {
    return this.removeAsync(key);
  }

  /** Atomic insert-if-absent rejects a SAML assertion ID that another request already used. */
  async saveIfAbsentAsync(key: string, value: string, expiresAtMs: number): Promise<boolean> {
    const result: unknown = await this.ds.query<unknown>(
      `INSERT INTO sso_saml_cache (cache_key, cache_value, expires_at)
       VALUES ($1, $2, to_timestamp($3 / 1000.0))
       ON CONFLICT (cache_key) DO UPDATE SET
         cache_value = EXCLUDED.cache_value, expires_at = EXCLUDED.expires_at
       WHERE sso_saml_cache.expires_at <= now()
       RETURNING cache_key`,
      [this.scoped(key), value, expiresAtMs],
    );
    return returnedRows<{ cache_key: string }>(result).length > 0;
  }

  private scoped(key: string): string {
    return `${this.scope}:${key}`;
  }
}
