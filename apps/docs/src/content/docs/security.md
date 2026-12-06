---
title: Security
description: SSRF protections, key rotation, signup modes, and reporting
---

## Provider URL policy

Custom provider endpoints (Ollama, OpenAI-compatible) are checked before use:

- Only `http` and `https` URLs without a query string or fragment are accepted.
- Addresses that resolve to loopback, link-local, private, or otherwise reserved ranges are
  blocked by default.
- `PROVIDER_URL_ALLOWLIST` and `PROVIDER_URL_DENYLIST` accept host names, IPs, or CIDR
  ranges. The deny list wins.
- `ALLOW_PRIVATE_PROVIDER_URLS=true` permits private addresses for a trusted, isolated
  deployment. Use it with the allowlist rather than by itself.

A blocked URL is a normalized provider error (`blocked_url`) and is safe to show to an
admin. Raw upstream bodies are never stored or returned.

## Secret handling

- Provider API keys are encrypted with AES-256-GCM under `ENCRYPTION_KEYS` and are never
  returned by the API after saving.
- Sessions and widget visitor tokens are signed, HTTP-only, and bound to `PUBLIC_URL`.
- Logs redact authorization headers, cookies, provider keys, and secret-bearing fields.
  The secret-leak e2e test exercises signup, login, credentials, chat failures, traces,
  diagnostics, and password-reset mail.
- Bot admins can select PII categories to redact from stored new messages and before model/tool
  calls. The detector covers common formats and does not guarantee detection of obfuscated data;
  see [Data handling](/data-handling/) for its exact scope.

## Staff multi-factor authentication

Staff accounts can enable authenticator MFA from **Account → Multi-factor authentication**. TOTP
secrets are encrypted, each accepted time step is single-use, and recovery codes are hashed and
single-use. Enabling or disabling MFA is recorded in the workspace audit log. See
[staff authentication](/security/staff-authentication/) for setup, recovery and key rotation.

## Enterprise identity

Workspace admins can configure OIDC or SAML sign-in and SCIM provisioning. Provider credentials
are encrypted, OAuth state is short-lived and one-use, and SAML request/assertion replay protection
uses Postgres. SCIM deprovisioning removes only the workspace membership and invalidates active
sessions; it does not delete the user or data in another workspace. See
[Enterprise authentication](/enterprise-auth/) for IdP setup, break-glass access and endpoint
details.

## Integration boundaries

- Workspace API keys are hashed, shown only once, scoped to one workspace, and checked against
  the required route scope on every request. Revoke them immediately when they are compromised.
- CRM credentials and webhook signing secrets are encrypted with `ENCRYPTION_KEYS`; they are not
  included in DTOs, audit metadata, logs, delivery errors, or database exports intended for
  operators.
- Webhook URLs are revalidated through `safeFetch` on every attempt. Redirects and DNS results are
  checked again, so a previously safe URL cannot be rebound to a private or link-local address.
- Webhook signatures cover the timestamp and exact raw body. Reject stale timestamps before doing
  any work and compare signatures in constant time.
- Integration payloads exclude prompts, hidden instructions, generation traces, provider request
  snapshots, credentials, and full transcripts. Supported CRM context sync sends only the
  summary and analysis fields an admin explicitly maps.
- The widget identity call is authorized by the signed visitor token and is scoped to that token's
  workspace and contact. Verify identity data in the host application before sending it.

See [Integrations](/integrations/) for the event envelope, scopes, provider matrix, and
disconnection behavior.

## Customer files and action networks

Customer uploads are signature-checked, size-limited, and scanned by ClamAV; an unavailable
scanner rejects the upload. Downloads are scoped to the visitor conversation or staff workspace.
File bytes go to the configured storage provider, which may be outside the AiLoom host. Local
Tesseract OCR returns a bounded preview for the visitor to review. See [Customer uploads](/customer-uploads/)
and [Data handling](/data-handling/) before enabling attachments.

Controlled actions use reviewed endpoints and schemas, customer ownership checks, configured
confirmation or approval, and an independent read-back. Public requests use the outbound URL
policy; private APIs require a registered private egress connection with a pinned origin. The
agent opens no inbound port and rejects redirects. See [Controlled actions](/controlled-actions/)
and [Private egress](/private-egress/).

## Rotating encryption keys

1. Add a new key with a higher version to `ENCRYPTION_KEYS`, keeping the old one:
   `v2:<new hex>,v1:<old hex>`.
2. Restart `api` and `worker`.
3. Run the re-encrypt job from the API image:

   ```bash
   docker compose -f deploy/docker-compose.yml --env-file .env \
     run --rm api node dist/cli/credentials-reencrypt.js
   ```

4. Watch the worker finish. Once no rows remain on the old version, remove `v1:` and
   restart again.

Never remove an old key before the re-encrypt job has finished; encrypted credentials that
cannot be decrypted are unrecoverable.

## Rotating auth secrets

`AUTH_SECRET` accepts a comma-separated list. Prepend a new secret, restart, and remove the
old one after the access-token lifetime has passed. Rotating `WIDGET_SECRET` invalidates
existing visitor sessions and forces the widget to create new ones.

## Signup modes

- `open`: anyone who reaches the signup page can create an account.
- `invite`: only invitation links from workspace admins work.
- `closed`: no new accounts, including invitations.

The first account on an empty instance always becomes the instance admin.

## Reporting a vulnerability

Do not open a public issue. Follow [SECURITY.md](https://github.com/li4nee/ailoom/blob/main/SECURITY.md)
for the private reporting address and expected response time. Include a reproduction and the
affected version (`/api/health/live` reports it).
