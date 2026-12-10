# Security review — v0.2.0 release candidate

Date: 2026-12-09
Reviewed tree: follow-up branch `test/browser-auth-procedures` (includes the browser and procedure persistence fixes below)
Reviewer: engineering self-review, Codex-assisted

This is a focused update of the v0.1.0 review. It examines SAML, OIDC, SCIM, action execution, private egress, uploads and the Caddy base image. It records the checks actually run in this environment and does not treat CI or prior audit results as current evidence.

## Result

The reviewed flows use workspace-scoped records, bounded inputs, encrypted secrets or payloads where applicable, and explicit replay/idempotency controls. I found no new exploitable authorization or request-validation issue in the reviewed paths.

The Caddy image still contains golang.org/x/net v0.60.0, below the fixed v0.62.0 release. The current Caddy tag and digest are unchanged. The existing acceptance rationale remains limited to the current static-file, JSON and SSE routes. The current Caddy binary also contains github.com/go-jose/go-jose/v3 v3.0.5, which has a separate HIGH-severity advisory with no v3 fix. That finding was not covered by the prior x/net acceptance and needs its own reachability assessment. The API image scan reports one CRITICAL and 75 HIGH findings, all currently marked without a fixed version by Trivy; Debian's tracker marks CVE-2026-6653 in Trixie as no-DSA/minor. Keep the new findings visible and do not represent the review as a clean image assessment. The v0.1.0-to-current Docker upgrade drill passed.

## Review evidence

| Check                                                             | Result                                                                                                                          |
| ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| Focused review of the six code paths below                        | Completed                                                                                                                       |
| API unit suite on this tree                                       | 925 passed; 8 failed, 1 skipped, 7 todo. Two ClamAV tests could not bind loopback; six subprocess tests were denied with EPERM. |
| API security unit selection                                       | 116 passed; 3 sandbox failures: two ClamAV loopback binds and one safe-fetch SWC child process denied with EPERM                |
| Action, private-egress, and procedure unit selection on this tree | 27 passed across four files                                                                                                     |
| TypeScript checks for API, admin, widget and browser E2E changes  | Passed for the changed surfaces                                                                                                 |
| Full E2E TypeScript project and targeted browser-spec ESLint      | Passed; action, procedure, upload, and SAML/MFA specs were linted                                                               |
| Admin component suite                                             | 188 passed across 35 files                                                                                                      |
| Widget suite                                                      | 67 passed across 12 files                                                                                                       |
| Widget typing-event component/transport tests                     | 14 passed                                                                                                                       |
| Full Playwright browser suite                                     | 22 passed on a clean Docker E2E stack built from the updated images (3.3 minutes)                                               |
| Visitor-confirmed action browser scenario                         | Passed: action wrote nothing before confirmation and wrote once after confirmation                                              |
| Procedure browser scenarios                                       | Passed: authoring, simulation, publishing, enabling, visitor confirmation and agent approval                                    |
| Upload, SAML redirect, and MFA browser scenarios                  | Passed, including visitor/agent upload exchange, outbound SAML request parameters, and MFA setup/login/disable                  |
| `bash deploy/scripts/upgrade-test.sh v0.1.0 HEAD`                 | Passed; existing user, workspace, bot and conversation remained, with two new messages after upgrade                            |
| `pnpm audit --prod`                                               | Passed: no known vulnerabilities                                                                                                |
| Trivy 0.77.0 API image scan (Debian 13.8)                         | 1 CRITICAL, 75 HIGH, all reported without a fixed version; zero remain with `--ignore-unfixed`                                  |
| Trivy 0.77.0 web image scan (Alpine 3.24.4)                       | No Alpine package findings after `apk upgrade`; 2 HIGH Go-module findings in Caddy (`x/net` and `go-jose/v3`)                   |

The focused API command selected enterprise-auth schema, action policy/runtime/private-egress, upload service, ClamAV scanner, and safe-fetch unit tests. It produced 116 passing tests and the three sandbox failures above. The full API unit run produced 925 passing tests, 8 failures, 1 skipped test, and 7 todo tests. Two ClamAV protocol tests failed because the sandbox denied binding `127.0.0.1`; the other six tests spawn Node subprocesses, and a direct `spawnSync(process.execPath, ...)` check returned `EPERM`. A top-level dependency-cruiser invocation completed successfully across 923 modules and 4,796 dependencies.

The local checkout contains 70 migration files, 34 added after v0.1.0. The upgrade drill completed against the v0.1.0 fixture and checked the migrated users, workspaces, bots and conversations. The API image now uses the pinned Node 24 Debian 13 image and installs current security updates before adding Tesseract; the web image upgrades Alpine runtime packages. These changes removed every currently fixable HIGH/CRITICAL image finding in the scan.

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

Public destinations go through the SSRF-safe safeFetch action policy. Private destinations require an explicitly configured egress route. Existing unit/integration coverage includes competing confirmation/approval attempts and tenant-scoped action runs. The passing browser suite covers procedure confirmation and the agent approval panel. It also verifies visitor email ownership, configures and tests a private-egress action, and asserts that the action writes nothing before the visitor confirms and writes once after confirmation. A direct action-run confirmation endpoint test through a real action side effect remains unverified.

## Private egress

Agent tokens contain 32 random bytes, are returned only at creation/rotation, stored as hashes, and can be revoked. A connection binds a workspace to one normalized origin. Jobs must stay on that origin, use a bounded method/header set, and fit a 64 KiB request limit; results are bounded to 128 KiB. Jobs and results are sealed at rest, the agent heartbeat must be recent, and requests expire on timeout. Token authentication is constant-time and workspace/action IDs are checked before a job is claimed or completed.

HTTP is accepted for configured origins as well as HTTPS to support private installations. Operators should use TLS where the network is not trusted, restrict agent host access, and configure only the exact systems actions need. The origin check does not constrain paths on that origin, so the configured system and action definition remain part of the trust boundary. See [ADR 013](adr/013-controlled-egress.md).

## Uploads

Visitor uploads require the bot's explicit allowAttachments setting and visitor consent. The configured size limit, supported type detection, and conversation ownership checks run before storage. Both visitor and agent attachments pass through ClamAV; scanner absence, timeout or malformed replies fail closed. Stored keys are generated, filenames are reduced to a basename and stripped of control characters, documents are extracted with bounded previews, and downloads are workspace/conversation/contact scoped. Uploads expire after 30 days. The bot cannot enable visitor uploads unless its primary, fallback and economy chat models support image input. See [ADR 014](adr/014-upload-storage-and-scanning.md).

Files and extracted text remain untrusted content and can contain prompt injection. They are not executable; model compatibility controls the image input path, while ordinary prompt defenses must continue to treat extracted text as visitor-supplied data. The initial ClamAV test attempt could not bind a local socket in the sandbox; the 2026-12-10 rerun with loopback permissions passed all scanner tests (see the addendum).

## Caddy base image

deploy/web.Dockerfile pins caddy:2.11.9-alpine@sha256:003a97808e781aa9f7e75cc2f43d34d461099031faf5e20faefb9f61126836f0. On 2026-12-09, the official [Caddy latest-release page](https://github.com/caddyserver/caddy/releases/latest) still redirected to v2.11.9, whose [go.mod](https://github.com/caddyserver/caddy/blob/v2.11.9/go.mod) declares golang.org/x/net v0.60.0. The Go [GO-2026-6860 advisory](https://pkg.go.dev/vuln/GO-2026-6860) marks versions before v0.62.0 vulnerable (CVE-2026-78661, HIGH); pkg.go.dev lists x/net v0.64.0 as current. No official Caddy release with the fixed dependency was available at this recheck, so the image finding remains open.

The current Caddy routes serve the admin bundle and proxy API JSON/SSE; they do not parse request bodies or proxied response bodies as HTML. This reduces the reachable surface for the x/net HTML-parser issue but does not remove the dependency finding. The Caddy binary also includes go-jose/v3 v3.0.5; [GHSA-mgcc-cww5-fp2q](https://github.com/advisories/GHSA-mgcc-cww5-fp2q) describes a denial of service when parsing attacker-controlled RSA JWKs, and no fix is published for v3. The compiled binary includes an optional `http.handlers.acme_server` module, but the deployed [Caddyfile](../deploy/Caddyfile) does not configure it or another public JWK endpoint. Its ACME client only consumes responses from the configured certificate authority. The described untrusted-JWK path is not reachable through this deployment's request routes. Keep the x/net acceptance recorded, track the unpatched module, and rescan before closing either item. Pulling `caddy:2.11.9-alpine` on 2026-12-09 returned the same pinned digest.

The API image scan used Trivy 0.77.0 and its current vulnerability database. It reported one CRITICAL and 75 HIGH package findings for Debian 13.8, with no fixed versions in the database; a repeat with `--ignore-unfixed` reported zero. Many are repeated across related Debian packages. The CRITICAL entry is CVE-2026-6653 in libxml2. The [Debian Security Tracker](https://security-tracker.debian.org/tracker/CVE-2026-6653) lists Trixie as vulnerable but marks it no-DSA/minor, while Trivy classifies the package finding as CRITICAL. The API's visitor-document paths use `unpdf`/PDF.js, Mammoth for DOCX, and JavaScript HTML/text extraction; they do not invoke libxml2. OCR accepts only PNG, JPEG, WebP, and GIF and invokes Tesseract with packaged language data; visitors cannot provide `.traineddata`. The reported libxml2 XML path and Tesseract model-file advisories are not reachable with these inputs. Other findings concern OS utilities and libraries absent from the API's request path. Keep the advisories in the scan record and reassess if native parsing or upload types change. The production dependency audit reported no known vulnerabilities. The upgraded Node base and current apt packages remove every API HIGH/CRITICAL finding for which Trivy currently reports a fix.

## Release gate and follow-ups

1. Assess the API image's no-fix findings, including CVE-2026-6653, against the actual upload/file-processing paths and record any risk acceptance.
2. Assess Caddy's go-jose/v3 advisory separately from the already accepted x/net issue; no v3 patch is available upstream.
3. Add a signed SAML callback browser scenario; current browser coverage verifies configuration and outbound redirect construction, not a complete signed assertion callback.
4. Keep the x/net acceptance recorded and recheck before each release until the image contains golang.org/x/net v0.62.0 or later.

Security disposition: **cleared for a v0.2.0 release under the existing Caddy x/net accepted-risk record**. The production dependency audit is clean, the upgrade drill passed, and all currently fixable image findings have been removed. The API libxml2/Tesseract advisories and Caddy go-jose advisory are documented as not reachable through the deployed request paths; retain them in image monitoring and repeat this reachability review if those paths change.

## Addendum — 2026-12-10

This follow-up checks the merged `main` tree after PRs #126 and #127. It covers the new dependency advisories, current test evidence, the pinned Caddy binary and all four Code Scanning alerts reported on 2026-12-10.

### Dependency advisories

The three Scorecard advisories—[GHSA-2xp8-p559-r942](https://github.com/advisories/GHSA-2xp8-p559-r942), [GHSA-9j36-46c5-8qff](https://github.com/advisories/GHSA-9j36-46c5-8qff), and [GHSA-4x64-245j-54h4](https://github.com/advisories/GHSA-4x64-245j-54h4)—affect `css-what` before 8.1.0. PR #126 adds a workspace override so the widget toolchain, docs toolchain, and API's `linkedom` production path all resolve to `css-what@8.1.0`. The upstream release fixes the parser and stringifier stack overflows and selector escaping issue. The Scorecard vulnerability alert #35 is now fixed.

Both `pnpm audit --prod --json` and `pnpm audit --json` reported zero advisories after the change. The full audit did not report these three newly published advisories, so the explicit override is still needed until the package audit database catches up.

### Verification rerun

The first test attempt ran inside the restricted sandbox and failed where tests needed loopback sockets, subprocesses, or Docker. Rerunning with those test permissions produced:

- `pnpm build`: passed.
- Non-browser workspace tests: API 933 passed (one skipped, seven todo), admin 190, widget 67, shared 72, eslint-config 38.
- `pnpm e2e`: all 22 browser tests passed, including action confirmation and approval, procedures, visitor/agent uploads, SAML redirect, MFA, and strict-CSP widget loading.
- PR #126 GitHub checks passed, including audit, unit, integration, Docker and browser E2E. PR #127's checks also passed.
- `pnpm audit --prod --json` and `pnpm audit --json`: zero vulnerabilities.

### Caddy base image recheck

The pinned digest in `deploy/web.Dockerfile` is unchanged. Running `caddy build-info` from that exact image on 2026-12-10 reports Caddy 2.11.9, Go 1.27.3, `golang.org/x/net v0.60.0`, and `github.com/go-jose/go-jose/v3 v3.0.5`. The [official Caddy releases page](https://github.com/caddyserver/caddy/releases) still shows v2.11.9 as latest; [CVE-2026-78661](https://access.redhat.com/security/cve/cve-2026-78661) is fixed in x/net v0.62.0 and later. The x/net finding therefore remains open under the documented reachability-limited acceptance. The separate go-jose/v3 finding remains documented and needs its own upstream fix or a Caddy release that removes the vulnerable module. This was a build-metadata recheck, not a new Trivy scan of the full web or API images.

### Code Scanning and repository controls

- Scorecard alert #35 is fixed by the `css-what` update. CodeQL alert #34 was dismissed as “used in tests” with a note: the HTTP script URL exists only in the isolated local E2E host-page fixture and is not shipped in production.
- Main now requires 11 CI checks, an up-to-date branch, one code-owner approval, approval of the latest push, and dismissal of stale reviews for non-admin contributors; force-pushes and branch deletion are disabled. Admin enforcement is deliberately disabled because `li4nee` is currently the only repository collaborator and cannot approve their own CODEOWNERS PR. Scorecard alert #1 remains open (score 5); full compliance needs admin enforcement and two approvals, which requires additional trusted maintainers.
- Scorecard alert #38 remains open at 26/27 merged PRs with CI tests. The uncovered PR is release-please PR #26, which had only CodeRabbit and GitGuardian checks. PR #127 adds a manual CI trigger for future release refs, but a dispatch against PR #26's exact old commit was rejected because that commit's workflow file predates the trigger. No synthetic status was added; the gap remains historical until PR #26 leaves Scorecard's recent sample.
