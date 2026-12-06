// SPDX-License-Identifier: AGPL-3.0-only
import { z } from 'zod';

const httpsUrl = z
  .url({ protocol: /^https$/ })
  .max(2_000)
  .refine((value) => {
    const url = new URL(value);
    return url.username === '' && url.password === '' && url.hash === '';
  });
const roleMappingSchema = z.record(z.string().trim().min(1).max(100), z.enum(['agent', 'admin']));
const domainsSchema = z.array(z.string().trim().toLowerCase().min(3).max(253)).max(100);

const shared = {
  enabled: z.boolean().default(false),
  roleMapping: roleMappingSchema.default({}),
  roleClaim: z.string().trim().min(1).max(100).default('groups'),
  allowedDomains: domainsSchema.default([]),
};

export const ssoConfigRequestSchema = z.discriminatedUnion('provider', [
  z.object({
    provider: z.literal('oidc'),
    ...shared,
    issuer: httpsUrl,
    clientId: z.string().trim().min(1).max(500),
    clientSecret: z.string().min(1).max(4_000),
  }),
  z.object({
    provider: z.literal('saml'),
    ...shared,
    idpIssuer: z.string().trim().min(1).max(1_000),
    entryPoint: httpsUrl,
    idpCertificate: z
      .string()
      .min(100)
      .max(20_000)
      .refine((value) => value.includes('BEGIN CERTIFICATE')),
    emailAttribute: z.string().trim().min(1).max(200).default('email'),
    nameAttribute: z.string().trim().min(1).max(200).default('name'),
  }),
]);

export type SsoConfigRequest = z.infer<typeof ssoConfigRequestSchema>;

export const scimUserRequestSchema = z.object({
  externalId: z.string().trim().min(1).max(255),
  userName: z.email().trim().max(255),
  active: z.boolean().default(true),
  displayName: z.string().trim().min(1).max(100).nullable().optional(),
  name: z
    .object({
      givenName: z.string().trim().max(100).optional(),
      familyName: z.string().trim().max(100).optional(),
      formatted: z.string().trim().max(100).optional(),
    })
    .optional(),
  roles: z.array(z.string().trim().min(1).max(100)).max(50).default([]),
});

export type ScimUserRequest = z.infer<typeof scimUserRequestSchema>;

export const scimPatchRequestSchema = z.object({
  Operations: z
    .array(
      z.object({
        op: z.enum(['add', 'replace', 'remove']),
        path: z.string().max(200).optional(),
        value: z.unknown().optional(),
      }),
    )
    .min(1)
    .max(20),
});
