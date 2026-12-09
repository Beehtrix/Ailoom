# Security review — v0.2.0 release candidate

Date: 2026-12-09
Reviewed tree: 3c1ca2a (test(e2e): cover confirmed action writes in widget)
Reviewer: engineering self-review, Codex-assisted

This is a focused update of the v0.1.0 review. It examines SAML, OIDC, SCIM, action execution, private egress, uploads and the Caddy base image. It records the checks actually run in this environment and does not treat CI or prior audit results as current evidence.

## Result

The reviewed flows use workspace-scoped records, bounded inputs, encrypted secrets or payloads where applicable, and explicit replay/idempotency controls. I found no new exploitable authorization or request-validation issue in the reviewed paths.

The Caddy image still contains a HIGH-severity golang.org/x/net version below the fixed release. The existing acceptance rationale remains limited to the current static-file, JSON and SSE routes. Keep this as an open release risk and recheck before publishing. The v0.1.0-to-current Docker upgrade drill was attempted but could not start because this environment denies access to the Docker socket; the upgrade path is therefore unverified here.

## Review evidence

| Check                                                             | Result                                                                                                                          |
| ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| Focused review of the six code paths below                        | Completed                                                                                                                       |
| API unit suite on this tree                                       | 925 passed; 8 failed, 1 skipped, 7 todo. Two ClamAV tests could not bind loopback; six subprocess tests were denied with EPERM. |
| API security unit selection                                       | 116 passed; 3 sandbox failures: two ClamAV loopback binds and one safe-fetch SWC child process denied with EPERM                |
| Action, private-egress, and procedure unit selection on this tree | 27 passed across four files                                                                                                     |
| TypeScript checks for API, admin, widget and browser E2E changes  | Passed for the changed surfaces                                                                                                 |
| Full E2E TypeScript project and targeted browser-spec ESLint      | Passed; action, procedure, upload, and SAML/MFA specs were linted                                                                 |
| Admin component suite                                               | 188 passed across 35 files                                                                                                       |
| Widget suite                                                        | 67 passed across 12 files                                                                                                        |
| Widget typing-event component/transport tests                     | 14 passed                                                                                                                       |
| Full Playwright browser suite                                     | Not run; the stack requires Docker                                                                                              |
| New visitor-confirmed action browser scenario                     | Added and typechecked/linted; Playwright global setup was blocked by Docker socket permissions                                  |
| bash deploy/scripts/upgrade-test.sh v0.1.0 HEAD                   | Blocked before image build: permission denied on /var/run/docker.sock                                                           |
| Fresh dependency audit and image scan                             | Not run in this review                                                                                                          |

The focused API command selected enterprise-auth schema, action policy/runtime/private-egress, upload service, ClamAV scanner, and safe-fetch unit tests. It produced 116 passing tests and the three sandbox failures above. The full API unit run produced 925 passing tests, 8 failures, 1 skipped test, and 7 todo tests. Two ClamAV protocol tests failed because the sandbox denied binding `127.0.0.1`; the other six tests spawn Node subprocesses, and a direct `spawnSync(process.execPath, ...)` check returned `EPERM`. A top-level dependency-cruiser invocation completed successfully across 923 modules and 4,796 dependencies.

The local checkout contains 70 migration files, 34 added after v0.1.0. The planned upgrade drill covers those migrations only when Docker can build and start both release images.

## SAML

enterprise-auth.schemas.ts requires HTTPS for the IdP entry point and checks that the configured certificate parses and is currently valid. enterprise-auth.service.ts uses the pinned @node-saml/node-saml 5.2.0 implementation with both assertion and response signatures required, in-response-to validation required, replayed assertions rejected, a five-minute assertion age, bounded clock skew, and a workspace-scoped SQL cache. RelayState is one-time consumed and is checked against the workspace slug before the response is accepted. Email domain and issuer are checked before resolving the identity. See [ADR 015](adr/015-saml-library.md).

SAML does not convey an upstream MFA signal to the local session service. A local MFA-enabled user must satisfy the application's MFA policy; an IdP response alone does not bypass it. The browser test covers configuration and outbound redirect construction, not a complete signed assertion callback.

## OIDC

The flow uses one-time state, a sealed nonce and PKCE verifier, and S256. The issuer must be HTTPS; discovery and token/JWKS requests use the bounded safeFetch provider policy with JSON content-type checks, size/time limits and redirects disabled. The returned discovery issuer must match the configured issuer, and authorization, token and JWKS endpoints must be HTTPS. ID tokens are checked for signature, issuer, audience, expiry and nonce. Login also requires email_verified, an allowed email domain and a bounded subject. Recognized amr values are the only upstream signal that can satisfy local MFA.

Discovery is performed on login and callback, so provider availability affects sign-in; errors fail closed. Evidence: enterprise-auth.service.ts and enterprise-auth.schemas.spec.ts.

## SCIM

SCIM credentials have a random scim_ token, are stored as a SHA-256 hash, and are compared in constant time. The workspace ID in the route scopes repository operations. An administrator can rotate the single active workspace token, invalidating the old one. Request schemas bound resource fields and page size; role mappings can assign agent/admin but not owner. Deactivation revokes every session for the provisioned user and writes an audit event.

The token has no built-in expiry; operators must protect it as a bearer secret and rotate it when staff or IdP access changes. SCIM is intentionally a workspace-level authority: compromise of that token permits provisioning and deprovisioning within that workspace.

## Actions and idempotency

ActionRuntimeService checks workspace enablement, tested definition/version, argument schema, verified contact identity, resource ownership and conversation ownership before creating a durable run. The idempotency key is paired with a request hash; reusing the key with different inputs conflicts. Customer confirmation and agent approval are separate states with database-guarded transitions and expiry. Before the write, execution rechecks the action version, workspace stop control, visitor identity and preconditions. The write includes the idempotency key, is issued once, and is followed by a read-back; ambiguous results stay unknown instead of being retried or reported as success.

Public destinations go through the SSRF-safe safeFetch action policy. Private destinations require an explicitly configured egress route. Existing unit/integration coverage includes competing confirmation/approval attempts and tenant-scoped action runs. Browser scenarios cover procedure confirmation and the agent approval panel. The latest tree adds a browser scenario that verifies visitor email ownership, configures and tests a private-egress action, and asserts that the action writes nothing before the visitor confirms and writes once after confirmation. Its Playwright run was blocked before test startup by Docker socket permissions, so it has no runtime pass result yet. A direct action-run confirmation endpoint test through a real action side effect remains unverified.

## Private egress

Agent tokens contain 32 random bytes, are returned only at creation/rotation, stored as hashes, and can be revoked. A connection binds a workspace to one normalized origin. Jobs must stay on that origin, use a bounded method/header set, and fit a 64 KiB request limit; results are bounded to 128 KiB. Jobs and results are sealed at rest, the agent heartbeat must be recent, and requests expire on timeout. Token authentication is constant-time and workspace/action IDs are checked before a job is claimed or completed.

HTTP is accepted for configured origins as well as HTTPS to support private installations. Operators should use TLS where the network is not trusted, restrict agent host access, and configure only the exact systems actions need. The origin check does not constrain paths on that origin, so the configured system and action definition remain part of the trust boundary. See [ADR 013](adr/013-controlled-egress.md).

## Uploads

Visitor uploads require the bot's explicit allowAttachments setting and visitor consent. The configured size limit, supported type detection, and conversation ownership checks run before storage. Both visitor and agent attachments pass through ClamAV; scanner absence, timeout or malformed replies fail closed. Stored keys are generated, filenames are reduced to a basename and stripped of control characters, documents are extracted with bounded previews, and downloads are workspace/conversation/contact scoped. Uploads expire after 30 days. The bot cannot enable visitor uploads unless its primary, fallback and economy chat models support image input. See [ADR 014](adr/014-upload-storage-and-scanning.md).

Files and extracted text remain untrusted content and can contain prompt injection. They are not executable; model compatibility controls the image input path, while ordinary prompt defenses must continue to treat extracted text as visitor-supplied data. The ClamAV unit tests could not bind a local socket in this sandbox, so their protocol assertions need CI confirmation.

## Caddy base image

deploy/web.Dockerfile pins caddy:2.11.9-alpine@sha256:003a97808e781aa9f7e75cc2f43d34d461099031faf5e20faefb9f61126836f0. On 2026-12-09, the official [Caddy latest-release page](https://github.com/caddyserver/caddy/releases/latest) still redirected to v2.11.9, whose [go.mod](https://github.com/caddyserver/caddy/blob/v2.11.9/go.mod) declares golang.org/x/net v0.60.0. The Go [GO-2026-6860 advisory](https://pkg.go.dev/vuln/GO-2026-6860) marks versions before v0.62.0 vulnerable (CVE-2026-78661, HIGH); pkg.go.dev lists x/net v0.64.0 as current. No official Caddy release with the fixed dependency was available at this recheck, so the image finding remains open.

The current Caddy routes serve the admin bundle and proxy API JSON/SSE; they do not parse request bodies or proxied response bodies as HTML. This reduces the reachable surface for the advisory's HTML-parser issue but does not remove the dependency finding. Keep the exception open, monitor a fixed Caddy release, then bump the tag and digest and rescan the image before closing it.

## Release gate and follow-ups

1. Run the v0.1.0 to release-candidate upgrade drill in a Docker-enabled environment and inspect the migration logs and data checks.
2. Re-run production dependency audit and scan both release images; refresh this review with the actual output.
3. Run the visitor-confirmed action scenario in a Docker-enabled environment and add a signed SAML callback browser scenario; the browser stack could not run here.
4. Recheck the Caddy dependency and retain the accepted-risk record until the image contains golang.org/x/net v0.62.0 or later.

Security disposition: **not cleared for a v0.2.0 release yet**. The code review found no new exploitable issue in the examined flows, but the base-image HIGH remains open and the required upgrade drill and current image/dependency scans are unverified.
