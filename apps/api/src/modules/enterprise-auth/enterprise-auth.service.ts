// SPDX-License-Identifier: AGPL-3.0-only
import { createHash, X509Certificate } from 'node:crypto';

import { Inject, Injectable } from '@nestjs/common';
import { generateServiceProviderMetadata, SAML, ValidateInResponseTo } from '@node-saml/node-saml';
import { DataSource } from 'typeorm';
import { z } from 'zod';

import type { Role } from '@app/shared';

import { APP_CONFIG, type AppConfig } from '../../common/config';
import { SecretBox, randomToken, sha256Hex, timingSafeEqualStr } from '../../common/crypto';
import { AppError } from '../../common/errors';
import { AUDIT_LOG, type AuditWriter } from '../../common/ports/audit';
import { providerPolicy } from '../../common/safe-fetch';
import { safeFetch } from '../../common/safe-fetch/safe-fetch';
import { AuthService, PasswordHasher, UsersRepository } from '../auth';
import {
  EnterpriseAuthRepository,
  SamlSqlCacheProvider,
  type SsoConfigRow,
} from './enterprise-auth.repository';
import {
  ssoConfigRequestSchema,
  type ScimUserRequest,
  type SsoConfigRequest,
} from './enterprise-auth.schemas';

const OIDC_JSON_LIMIT = 1024 * 1024;
const SCIM_SCHEMA = 'urn:ietf:params:scim:api:messages:2.0:ListResponse';
const SCIM_USER_SCHEMA = 'urn:ietf:params:scim:schemas:core:2.0:User';

type RoleMapping = Record<string, 'agent' | 'admin'>;

// Kept as a separate function so unit tests can exercise exact issuer and endpoint checks.
export function validHttpsEndpoint(value: unknown): value is string {
  if (typeof value !== 'string' || !URL.canParse(value)) return false;
  const url = new URL(value);
  return url.protocol === 'https:' && url.username === '' && url.password === '' && url.hash === '';
}

interface OidcMetadata {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  jwks_uri: string;
}

function emailDomain(email: string): string {
  return email.slice(email.lastIndexOf('@') + 1).toLowerCase();
}

function strings(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.filter((item): item is string => typeof item === 'string');
  return [];
}

export function mapFederatedRole(values: unknown, mapping: RoleMapping): Exclude<Role, 'owner'> {
  for (const candidate of strings(values)) {
    const role = mapping[candidate] ?? mapping[candidate.toLowerCase()];
    if (role === 'admin' || role === 'agent') return role;
  }
  return 'agent';
}

function displayName(user: ScimUserRequest): string | null {
  const direct = user.displayName ?? user.name?.formatted;
  if (direct !== undefined && direct.trim() !== '') return direct.trim();
  const composed = [user.name?.givenName, user.name?.familyName]
    .filter((part): part is string => typeof part === 'string' && part.trim() !== '')
    .join(' ');
  return composed === '' ? null : composed;
}

/** OIDC/SAML sign-in, bounded SCIM provisioning, and encrypted workspace identity settings. */
@Injectable()
export class EnterpriseAuthService {
  private readonly safeProviderPolicy;

  constructor(
    private readonly ds: DataSource,
    private readonly repository: EnterpriseAuthRepository,
    private readonly secrets: SecretBox,
    private readonly users: UsersRepository,
    private readonly passwords: PasswordHasher,
    private readonly auth: AuthService,
    @Inject(APP_CONFIG) private readonly appConfig: AppConfig,
    @Inject(AUDIT_LOG) private readonly audit: AuditWriter,
  ) {
    this.safeProviderPolicy = {
      ...providerPolicy(appConfig),
      maxBytes: OIDC_JSON_LIMIT,
      totalTimeoutMs: 12_000,
      maxRedirects: 0,
      contentTypes: ['application/json'],
    };
  }

  async settings(workspaceId: string): Promise<Record<string, unknown>> {
    const row = await this.repository.ssoForWorkspace(workspaceId);
    if (row === null) return { configured: false, enabled: false, provider: null };
    const parsed = this.configFrom(row);
    if (parsed.provider === 'oidc') {
      return {
        configured: true,
        provider: parsed.provider,
        enabled: parsed.enabled,
        issuer: parsed.issuer,
        clientId: parsed.clientId,
        allowedDomains: parsed.allowedDomains,
        roleMapping: parsed.roleMapping,
        roleClaim: parsed.roleClaim,
        clientSecretConfigured: true,
      };
    }
    return {
      configured: true,
      provider: parsed.provider,
      enabled: parsed.enabled,
      idpIssuer: parsed.idpIssuer,
      entryPoint: parsed.entryPoint,
      allowedDomains: parsed.allowedDomains,
      roleMapping: parsed.roleMapping,
      roleClaim: parsed.roleClaim,
      emailAttribute: parsed.emailAttribute,
      nameAttribute: parsed.nameAttribute,
      idpCertificateConfigured: true,
    };
  }

  async configure(
    workspaceId: string,
    actorUserId: string,
    input: unknown,
  ): Promise<Record<string, unknown>> {
    const config = ssoConfigRequestSchema.parse(input);
    this.validateProviderConfig(config);
    const roleMapping = config.roleMapping;
    const sealed = this.secrets.seal(JSON.stringify(config));
    await this.repository.saveSso({
      workspaceId,
      provider: config.provider,
      enabled: config.enabled,
      sealed,
      roleMapping,
    });
    await this.audit.record({
      workspaceId,
      actorUserId,
      action: 'auth.sso_configured',
      targetType: 'workspace_sso_config',
      targetId: workspaceId,
      metadata: { provider: config.provider, enabled: config.enabled },
    });
    return this.settings(workspaceId);
  }

  async rotateScimToken(workspaceId: string, actorUserId: string): Promise<{ token: string }> {
    const token = `scim_${randomToken(32)}`;
    await this.repository.saveScimToken(workspaceId, token);
    await this.audit.record({
      workspaceId,
      actorUserId,
      action: 'auth.scim_token_rotated',
      targetType: 'workspace_scim_credential',
      targetId: workspaceId,
      metadata: { suffix: token.slice(-8) },
    });
    return { token };
  }

  scimStatus(workspaceId: string) {
    return this.repository.scimStatus(workspaceId);
  }

  async startLogin(workspaceSlug: string): Promise<string> {
    const row = await this.repository.ssoForSlug(workspaceSlug);
    if (row === null) throw new AppError('not_found');
    const config = this.configFrom(row);
    const state = randomToken(32);
    if (config.provider === 'oidc') {
      const metadata = await this.discover(config.issuer);
      const nonce = randomToken(32);
      const codeVerifier = randomToken(48);
      const codeChallenge = createHash('sha256').update(codeVerifier).digest('base64url');
      await this.repository.createState({
        state,
        workspaceId: row.workspace_id,
        provider: 'oidc',
        sealed: this.secrets.seal(JSON.stringify({ nonce, codeVerifier })),
      });
      const target = new URL(metadata.authorization_endpoint);
      target.searchParams.set('response_type', 'code');
      target.searchParams.set('client_id', config.clientId);
      target.searchParams.set('redirect_uri', this.oidcCallback(row.workspace_slug));
      target.searchParams.set('scope', 'openid email profile');
      target.searchParams.set('state', state);
      target.searchParams.set('nonce', nonce);
      target.searchParams.set('code_challenge', codeChallenge);
      target.searchParams.set('code_challenge_method', 'S256');
      return target.href;
    }

    await this.repository.createState({
      state,
      workspaceId: row.workspace_id,
      provider: 'saml',
      sealed: this.secrets.seal(JSON.stringify({ nonce: null, codeVerifier: null })),
    });
    const saml = this.saml(config, row.workspace_slug);
    return saml.getAuthorizeUrlAsync(state, {});
  }

  async samlMetadata(workspaceSlug: string): Promise<string> {
    const row = await this.repository.ssoForSlug(workspaceSlug, false);
    if (row?.provider !== 'saml') throw new AppError('not_found');
    const config = this.configFrom(row);
    if (config.provider !== 'saml') throw new AppError('not_found');
    const entityId = `${this.appConfig.publicUrl.origin}/api/v1/sso/${encodeURIComponent(workspaceSlug)}/saml/metadata`;
    return generateServiceProviderMetadata({
      issuer: entityId,
      callbackUrl: `${this.appConfig.publicUrl.origin}/api/v1/sso/${encodeURIComponent(workspaceSlug)}/saml/callback`,
      identifierFormat: null,
      wantAssertionsSigned: true,
    });
  }

  async completeOidc(input: {
    workspaceSlug: string;
    state: string;
    code: string;
    meta: { userAgent: string; ip: string };
  }): Promise<{ accessToken: string; refreshToken: string }> {
    const state = await this.repository.consumeState(input.state);
    if (state?.provider !== 'oidc') throw new AppError('unauthorized');
    const statePayload = this.openState(state);
    if (statePayload.nonce === null || statePayload.codeVerifier === null)
      throw new AppError('unauthorized');
    const row = await this.repository.ssoForWorkspace(state.workspace_id);
    if (row?.workspace_slug !== input.workspaceSlug || row.provider !== 'oidc' || !row.enabled) {
      throw new AppError('unauthorized');
    }
    const config = this.configFrom(row);
    if (config.provider !== 'oidc') throw new AppError('unauthorized');
    const metadata = await this.discover(config.issuer);
    const tokenResponse = await safeFetch(
      metadata.token_endpoint,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          accept: 'application/json',
        },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code: input.code,
          redirect_uri: this.oidcCallback(row.workspace_slug),
          client_id: config.clientId,
          client_secret: config.clientSecret,
          code_verifier: statePayload.codeVerifier,
        }),
      },
      this.safeProviderPolicy,
    );
    if (!tokenResponse.ok) throw new AppError('unauthorized');
    const tokenBody = (await tokenResponse.json()) as { id_token?: unknown };
    if (typeof tokenBody.id_token !== 'string' || tokenBody.id_token.length > 32_000) {
      throw new AppError('unauthorized');
    }
    const jwksResponse = await safeFetch(
      metadata.jwks_uri,
      { method: 'GET' },
      this.safeProviderPolicy,
    );
    if (!jwksResponse.ok) throw new AppError('unauthorized');
    const jwksBody = (await jwksResponse.json()) as { keys?: unknown };
    if (!Array.isArray(jwksBody.keys) || jwksBody.keys.length > 50)
      throw new AppError('unauthorized');
    const { createLocalJWKSet, jwtVerify } = await import('jose');
    const keySet = createLocalJWKSet(jwksBody as Parameters<typeof createLocalJWKSet>[0]);
    const { payload } = await jwtVerify(tokenBody.id_token, keySet, {
      issuer: config.issuer,
      audience: config.clientId,
      currentDate: new Date(),
    });
    if (payload['nonce'] !== statePayload.nonce) throw new AppError('unauthorized');
    const email = typeof payload['email'] === 'string' ? payload['email'].trim().toLowerCase() : '';
    const verified = payload['email_verified'] === true;
    if (!verified || email === '') throw new AppError('unauthorized');
    this.assertAllowedDomain(email, config.allowedDomains);
    const subject = typeof payload.sub === 'string' ? payload.sub : '';
    if (subject === '' || subject.length > 255) throw new AppError('unauthorized');
    const role = mapFederatedRole(payload[config.roleClaim], config.roleMapping);
    const name = typeof payload['name'] === 'string' ? payload['name'].slice(0, 100) : null;
    const userId = await this.resolveFederatedIdentity(
      row,
      config.issuer,
      subject,
      email,
      name,
      role,
    );
    const amr = strings(payload['amr']).map((method) => method.toLowerCase());
    const tokens = await this.auth.loginFederated(
      userId,
      input.meta,
      amr.some((m) => ['mfa', 'otp', 'webauthn'].includes(m)),
    );
    await this.recordLogin(row.workspace_id, userId, 'oidc', role);
    return tokens;
  }

  async completeSaml(input: {
    workspaceSlug: string;
    samlResponse: string;
    relayState: string;
    meta: { userAgent: string; ip: string };
  }): Promise<{ accessToken: string; refreshToken: string }> {
    const state = await this.repository.consumeState(input.relayState);
    if (state?.provider !== 'saml') throw new AppError('unauthorized');
    this.openState(state);
    const row = await this.repository.ssoForWorkspace(state.workspace_id);
    if (row?.workspace_slug !== input.workspaceSlug || row.provider !== 'saml' || !row.enabled) {
      throw new AppError('unauthorized');
    }
    const config = this.configFrom(row);
    if (config.provider !== 'saml') throw new AppError('unauthorized');
    const saml = this.saml(config, row.workspace_slug);
    const result = await saml.validatePostResponseAsync({
      SAMLResponse: input.samlResponse,
      RelayState: input.relayState,
    });
    const profile = result.profile;
    if (profile === null || result.loggedOut) throw new AppError('unauthorized');
    if (profile.issuer !== config.idpIssuer) throw new AppError('unauthorized');
    const subject = profile.nameID;
    const attributes = profile as Record<string, unknown>;
    const emailValue = attributes[config.emailAttribute] ?? profile.email ?? profile.mail;
    const email = strings(emailValue)[0]?.trim().toLowerCase() ?? '';
    if (email === '' || subject === '') throw new AppError('unauthorized');
    this.assertAllowedDomain(email, config.allowedDomains);
    const name = strings(attributes[config.nameAttribute])[0]?.slice(0, 100) ?? null;
    const role = mapFederatedRole(attributes[config.roleClaim], config.roleMapping);
    const userId = await this.resolveFederatedIdentity(
      row,
      config.idpIssuer,
      subject,
      email,
      name,
      role,
    );
    const tokens = await this.auth.loginFederated(userId, input.meta, false);
    await this.recordLogin(row.workspace_id, userId, 'saml', role);
    return tokens;
  }

  async authenticateScim(workspaceId: string, bearer: string | undefined): Promise<void> {
    const token = /^Bearer\s+(\S+)$/i.exec(bearer ?? '')?.[1];
    if (token === undefined) throw new AppError('unauthorized');
    const expected = await this.repository.scimTokenHash(workspaceId);
    if (expected === null || !timingSafeEqualStr(expected, sha256Hex(token))) {
      throw new AppError('unauthorized');
    }
  }

  async listScim(workspaceId: string, startIndex = 1, count = 100) {
    const page = await this.repository.listScimUsers(workspaceId, {
      limit: count,
      offset: startIndex - 1,
    });
    return {
      schemas: [SCIM_SCHEMA],
      totalResults: page.totalResults,
      startIndex,
      itemsPerPage: page.rows.length,
      Resources: page.rows.map((row) => this.scimResource(row)),
    };
  }

  async scimGet(workspaceId: string, externalId: string) {
    const user = await this.repository.scimUser(workspaceId, externalId);
    if (user === null) throw new AppError('not_found');
    return this.scimResource(user);
  }

  async scimUpsert(workspaceId: string, input: ScimUserRequest, priorExternalId?: string) {
    const email = input.userName.trim().toLowerCase();
    const name = displayName(input);
    const configRow = await this.repository.ssoForWorkspace(workspaceId);
    const mapping: RoleMapping = configRow?.role_mapping ?? {};
    const role = mapFederatedRole(input.roles, mapping);
    const targetExternalId = priorExternalId ?? input.externalId;
    const previouslyActive =
      (await this.repository.scimUser(workspaceId, targetExternalId))?.active ?? false;
    const userId = await this.ds.transaction(async (manager) => {
      let resolvedUserId = await this.repository.findScimUser(workspaceId, targetExternalId);
      if (resolvedUserId === null) {
        let user = await this.users.findByEmail(email);
        if (user === null) {
          user = await this.users.insert(
            {
              email,
              passwordHash: await this.passwords.hash(randomToken()),
              name,
              isInstanceAdmin: false,
              emailVerifiedAt: new Date(),
            },
            manager,
          );
        } else {
          await this.users.update(
            user.id,
            { emailVerifiedAt: user.emailVerifiedAt ?? new Date(), name },
            manager,
          );
        }
        resolvedUserId = user.id;
        await this.repository.saveScimIdentity(
          manager,
          workspaceId,
          targetExternalId,
          resolvedUserId,
          role,
          input.active,
        );
      } else {
        resolvedUserId = await this.repository.updateScimProfile(
          manager,
          workspaceId,
          targetExternalId,
          email,
          name,
          role,
          input.active,
        );
      }
      if (resolvedUserId === null) throw new AppError('not_found');
      return resolvedUserId;
    });
    if (!input.active && previouslyActive)
      await this.deprovision(workspaceId, userId, targetExternalId);
    return this.scimGet(workspaceId, targetExternalId);
  }

  async scimPatch(workspaceId: string, externalId: string, active: boolean) {
    const current = await this.repository.scimUser(workspaceId, externalId);
    if (current === null) throw new AppError('not_found');
    if (current.active === active) return this.scimResource(current);
    const userId = await this.ds.transaction(async (manager) =>
      active
        ? await this.repository.activateScimUser(manager, workspaceId, externalId)
        : await this.repository.deactivateScimUser(manager, workspaceId, externalId),
    );
    if (userId === null) throw new AppError('not_found');
    if (!active) {
      await this.deprovision(workspaceId, userId, externalId);
    }
    return this.scimGet(workspaceId, externalId);
  }

  async scimDelete(workspaceId: string, externalId: string): Promise<void> {
    const userId = await this.ds.transaction((manager) =>
      this.repository.deprovisionScimUser(manager, workspaceId, externalId),
    );
    if (userId !== null) await this.deprovision(workspaceId, userId, externalId);
  }

  private async deprovision(
    workspaceId: string,
    userId: string,
    externalId: string,
  ): Promise<void> {
    await this.auth.revokeAllSessions(userId);
    await this.audit.record({
      workspaceId,
      actorUserId: null,
      action: 'auth.scim_identity_deprovisioned',
      targetType: 'scim_identity',
      targetId: userId,
      metadata: { externalId },
    });
  }

  private async resolveFederatedIdentity(
    row: SsoConfigRow,
    issuer: string,
    subject: string,
    email: string,
    name: string | null,
    role: Exclude<Role, 'owner'>,
  ): Promise<string> {
    const userId = await this.repository.findFederatedUser(row.workspace_id, issuer, subject);
    if (userId !== null) {
      const member = await this.ds.query<{ user_id: string }[]>(
        'SELECT user_id FROM memberships WHERE workspace_id = $1 AND user_id = $2',
        [row.workspace_id, userId],
      );
      if (member.length === 0) throw new AppError('unauthorized');
      return userId;
    }

    const existingUser = await this.users.findByEmail(email);
    const passwordHash = existingUser === null ? await this.passwords.hash(randomToken()) : null;
    return this.ds.transaction(async (manager) => {
      let user = existingUser;
      if (user === null) {
        user = await this.users.insert(
          {
            email,
            passwordHash: passwordHash ?? '',
            name,
            isInstanceAdmin: false,
            emailVerifiedAt: new Date(),
          },
          manager,
        );
      } else {
        await this.users.update(
          user.id,
          {
            emailVerifiedAt: user.emailVerifiedAt ?? new Date(),
            ...(user.name === null ? { name } : {}),
          },
          manager,
        );
      }
      const saved = await this.repository.saveFederatedIdentity(
        manager,
        row.workspace_id,
        issuer,
        subject,
        user.id,
        role,
      );
      if (!saved) throw new AppError('unauthorized');
      return user.id;
    });
  }

  private configFrom(row: SsoConfigRow): SsoConfigRequest {
    const raw = this.secrets.open({
      ciphertext: row.config_ciphertext,
      iv: row.config_iv,
      tag: row.config_tag,
      keyVersion: row.config_key_version,
    });
    const parsed = ssoConfigRequestSchema.safeParse(JSON.parse(raw) as unknown);
    if (!parsed.success || parsed.data.provider !== row.provider)
      throw new AppError('internal_error');
    return parsed.data;
  }

  private openState(state: {
    state_ciphertext: Buffer;
    state_iv: Buffer;
    state_tag: Buffer;
    state_key_version: number;
  }): { nonce: string | null; codeVerifier: string | null } {
    const raw = this.secrets.open({
      ciphertext: state.state_ciphertext,
      iv: state.state_iv,
      tag: state.state_tag,
      keyVersion: state.state_key_version,
    });
    return z
      .object({ nonce: z.string().nullable(), codeVerifier: z.string().nullable() })
      .parse(JSON.parse(raw) as unknown);
  }

  private async discover(issuer: string): Promise<OidcMetadata> {
    const url = `${issuer.replace(/\/$/, '')}/.well-known/openid-configuration`;
    const response = await safeFetch(url, { method: 'GET' }, this.safeProviderPolicy);
    if (!response.ok) throw new AppError('unauthorized');
    const body = (await response.json()) as Partial<OidcMetadata>;
    if (
      body.issuer !== issuer ||
      !validHttpsEndpoint(body.authorization_endpoint) ||
      !validHttpsEndpoint(body.token_endpoint) ||
      !validHttpsEndpoint(body.jwks_uri)
    ) {
      throw new AppError('unauthorized');
    }
    return body as OidcMetadata;
  }

  private saml(config: Extract<SsoConfigRequest, { provider: 'saml' }>, slug: string) {
    const entityId = `${this.appConfig.publicUrl.origin}/api/v1/sso/${encodeURIComponent(slug)}/saml/metadata`;
    return new SAML({
      entryPoint: config.entryPoint,
      idpIssuer: config.idpIssuer,
      idpCert: config.idpCertificate,
      issuer: entityId,
      audience: entityId,
      callbackUrl: `${this.appConfig.publicUrl.origin}/api/v1/sso/${encodeURIComponent(slug)}/saml/callback`,
      identifierFormat: null,
      wantAssertionsSigned: true,
      wantAuthnResponseSigned: true,
      validateInResponseTo: ValidateInResponseTo.always,
      rejectReplayedAssertions: true,
      requestIdExpirationPeriodMs: 10 * 60 * 1000,
      maxAssertionAgeMs: 5 * 60 * 1000,
      acceptedClockSkewMs: 60_000,
      cacheProvider: new SamlSqlCacheProvider(this.ds, slug),
    });
  }

  private oidcCallback(slug: string): string {
    return `${this.appConfig.publicUrl.origin}/api/v1/sso/${encodeURIComponent(slug)}/oidc/callback`;
  }

  private validateProviderConfig(config: SsoConfigRequest): void {
    for (const domain of config.allowedDomains) {
      if (!/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i.test(domain)) {
        throw new AppError('validation_failed');
      }
    }
    if (config.provider === 'saml') {
      try {
        const certificate = new X509Certificate(config.idpCertificate);
        const now = Date.now();
        if (Date.parse(certificate.validFrom) > now || Date.parse(certificate.validTo) <= now) {
          throw new AppError('validation_failed');
        }
      } catch (error) {
        if (error instanceof AppError) throw error;
        throw new AppError('validation_failed', { cause: error });
      }
    }
  }

  private assertAllowedDomain(email: string, domains: string[]): void {
    if (domains.length > 0 && !domains.includes(emailDomain(email)))
      throw new AppError('unauthorized');
  }

  private async recordLogin(workspaceId: string, userId: string, provider: string, role: string) {
    await this.audit.record({
      workspaceId,
      actorUserId: userId,
      action: 'auth.sso_login_succeeded',
      targetType: 'user',
      targetId: userId,
      metadata: { provider, role },
    });
  }

  private scimResource(user: {
    external_id: string;
    user_id: string;
    email: string;
    name: string | null;
    active: boolean;
    role: 'agent' | 'admin';
  }) {
    return {
      schemas: [SCIM_USER_SCHEMA],
      id: user.external_id,
      externalId: user.external_id,
      userName: user.email,
      displayName: user.name,
      active: user.active,
      meta: { resourceType: 'User' },
    };
  }
}
