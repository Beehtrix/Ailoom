// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';

import { scimUserRequestSchema, ssoConfigRequestSchema } from './enterprise-auth.schemas';
import { mapFederatedRole, validHttpsEndpoint } from './enterprise-auth.service';

describe('enterprise identity configuration', () => {
  it('requires HTTPS OIDC issuers and keeps client credentials in the accepted config shape', () => {
    const valid = ssoConfigRequestSchema.safeParse({
      provider: 'oidc',
      issuer: 'https://id.example.com/tenant',
      clientId: 'ailoom',
      clientSecret: 'idp-client-secret',
      roleMapping: { support_admins: 'admin', support_agents: 'agent' },
    });
    const insecure = ssoConfigRequestSchema.safeParse({
      provider: 'oidc',
      issuer: 'http://id.example.com',
      clientId: 'ailoom',
      clientSecret: 'idp-client-secret',
    });

    expect(valid.success).toBe(true);
    expect(insecure.success).toBe(false);
  });

  it('rejects IdP mappings that attempt to grant owner', () => {
    const result = ssoConfigRequestSchema.safeParse({
      provider: 'oidc',
      issuer: 'https://id.example.com',
      clientId: 'ailoom',
      clientSecret: 'idp-client-secret',
      roleMapping: { company_owners: 'owner' },
    });

    expect(result.success).toBe(false);
    expect(
      mapFederatedRole(['company_owners', 'support_admins'], { support_admins: 'admin' }),
    ).toBe('admin');
    expect(mapFederatedRole('unknown', {})).toBe('agent');
  });

  it('requires a trusted SAML certificate and HTTPS IdP endpoints', () => {
    const result = ssoConfigRequestSchema.safeParse({
      provider: 'saml',
      idpIssuer: 'https://id.example.com/saml',
      entryPoint: 'https://id.example.com/sso',
      idpCertificate: `-----BEGIN CERTIFICATE-----\n${'A'.repeat(120)}\n-----END CERTIFICATE-----`,
    });

    expect(result.success).toBe(true);
    expect(validHttpsEndpoint('https://id.example.com/token')).toBe(true);
    expect(validHttpsEndpoint('http://id.example.com/token')).toBe(false);
    expect(validHttpsEndpoint('https://user:pass@id.example.com/token')).toBe(false);
  });

  it('bounds SCIM identity fields and requires a valid email username', () => {
    expect(
      scimUserRequestSchema.safeParse({ externalId: 'id-1', userName: 'agent@example.com' })
        .success,
    ).toBe(true);
    expect(
      scimUserRequestSchema.safeParse({ externalId: '', userName: 'not-an-email' }).success,
    ).toBe(false);
  });
});
