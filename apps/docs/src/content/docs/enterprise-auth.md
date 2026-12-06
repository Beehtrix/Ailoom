---
title: Enterprise authentication
description: Configure OIDC or SAML sign-in and SCIM user provisioning
---

AiLoom supports workspace scoped OIDC and SAML sign-in, plus SCIM 2.0 user provisioning. The
workspace database remains the source of truth for access: an IdP can map a person to `agent` or
`admin`, while `owner` can only be assigned through AiLoom's ownership transfer flow.

## Configure OIDC

An authenticated workspace admin can save the IdP settings at
`PUT /api/v1/workspaces/{workspaceId}/sso`:

```json
{
  "provider": "oidc",
  "enabled": true,
  "issuer": "https://id.example.com/tenant",
  "clientId": "ailoom-support",
  "clientSecret": "replace-with-the-client-secret",
  "roleClaim": "groups",
  "allowedDomains": ["example.com"],
  "roleMapping": {
    "support-admins": "admin",
    "support-agents": "agent"
  }
}
```

Register this callback with the IdP:

```text
{PUBLIC_URL}/api/v1/sso/{workspaceSlug}/oidc/callback
```

Start sign-in at `{PUBLIC_URL}/api/v1/sso/{workspaceSlug}/login`. AiLoom discovers the issuer,
uses authorization code with PKCE, validates the issuer, audience, signature, state and nonce, and
requires a verified email. State values are one-use, expire after ten minutes, and the nonce and
PKCE verifier are encrypted at rest. IdP endpoints are fetched through the configured provider
network policy; use the provider URL allowlist when the IdP is self-hosted.

Unknown group claims map to `agent`. `roleMapping` accepts only `agent` and `admin`; the SSO and
SCIM endpoints cannot grant `owner`. When an existing owner signs in, their owner role is preserved.

## Configure SAML

Save a SAML configuration to the same workspace endpoint:

```json
{
  "provider": "saml",
  "enabled": false,
  "idpIssuer": "https://id.example.com/saml/metadata",
  "entryPoint": "https://id.example.com/sso",
  "idpCertificate": "-----BEGIN CERTIFICATE-----\n...\n-----END CERTIFICATE-----",
  "emailAttribute": "email",
  "nameAttribute": "displayName",
  "roleClaim": "groups",
  "allowedDomains": ["example.com"],
  "roleMapping": { "support-admins": "admin", "support-agents": "agent" }
}
```

Give the IdP this service-provider metadata URL:

```text
{PUBLIC_URL}/api/v1/sso/{workspaceSlug}/saml/metadata
```

The assertion consumer URL is
`{PUBLIC_URL}/api/v1/sso/{workspaceSlug}/saml/callback`. AiLoom requires signed assertions and
responses, a matching issuer and audience, a live certificate, a ten-minute request correlation
window, and replay rejection. Request IDs and assertion IDs use a shared Postgres cache with atomic
consume and insert-if-absent operations, so concurrent callbacks and multiple API processes share
the same replay protection. Rotate an IdP certificate by updating the workspace configuration
before the old certificate expires.

## Provision with SCIM

An admin creates or rotates the SCIM bearer credential with
`POST /api/v1/workspaces/{workspaceId}/scim-token`. The secret is shown once. Store it in the IdP
and send it as `Authorization: Bearer …` to:

```text
{PUBLIC_URL}/api/scim/v2/{workspaceId}/Users
```

The user resource supports create, read, replace, active-state patch, delete, and paginated list
operations. SCIM group values use the workspace's `roleMapping`; an unmapped or missing group is
an `agent`. Token rotation invalidates the previous credential immediately. AiLoom stores only its
hash and an eight-character display suffix.

Deactivation removes the workspace membership, deletes linked SSO identity bindings, and revokes
the user's active sessions promptly. It preserves the user and any memberships in other workspaces.
Deleting a SCIM resource also removes its workspace SCIM identity. These operations do not delete
the conversation history or the global user record.

## Break-glass and audit

SSO is an additional sign-in method; it does not disable the existing password flow. Keep a
workspace owner account with a separately managed password and MFA as the break-glass path. Staff
accounts with local TOTP enabled must complete that second factor; OIDC must report `mfa`, `otp`, or
`webauthn` in the signed `amr` claim for the federation flow to satisfy it.

Configuration changes, successful federated logins, SCIM token rotations and deprovisioning append
workspace audit events. Secrets, assertion contents, access tokens and SCIM bearer values are not
recorded in audit metadata.

See [staff MFA](/security/#staff-multi-factor-authentication) and
[security](/security/) for key rotation and deployment guidance.
