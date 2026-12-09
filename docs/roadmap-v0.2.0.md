# AiLoom roadmap and open work — v0.2.0 snapshot

**Snapshot date:** 2026-12-09 · **Latest release:** `v0.2.0` · **Stage:** public beta

This document separates shipped behavior from follow-up work. The GitHub issue list is the live
source of assignments and changes; this is a dated snapshot of the 31 open issues observed on
2026-12-09. Do not interpret old phase tables in [`spec.md`](spec.md) or the December 3 proposal as
the current delivery status. See the [product and architecture overview](project-overview-v0.2.0.md)
for the full v0.2.0 inventory.

## Shipped by v0.2.0

The release includes the self-hosted support platform and the feature families documented in the
[changelog](../CHANGELOG.md): knowledge-grounded answers and evaluation; the embeddable widget and
shared inbox; agent routing and operations; CRM, webhook, Slack, and Zendesk handoff integration
paths; controlled actions and resumable procedures; visitor identity verification; private egress;
customer uploads; MFA/OIDC/SAML/SCIM; task-quality reporting; privacy controls; contact erasure;
conversation operations; and release/upgrade tooling.

Key recently shipped roadmap items include:

- Five chat pipeline stages composed by `ChatOrchestrator`.
- Durable action idempotency and persisted procedure state machine.
- Controlled outbound HTTP and the private egress agent.
- Quarantined upload handling with configurable model compatibility, malware scanning, and OCR.
- Customer confirmation and optional agent approval, with independent read-back verification.
- Offline-aware handoff, idle close, conversation tags, widget locales, Slack handoff alerts,
  starter questions, transcript email, CSV export, individual contact erasure, visitor blocks,
  inbox shortcuts and bulk actions, and agent attachments.
- Browser scenarios for visitor action confirmation, procedure authoring/publishing/approval,
  uploads, SAML redirect construction, and MFA setup/login/disable.

## Open GitHub issues

All entries below were open on the snapshot date. Labels and issue status can change; use the
[live issue list](https://github.com/li4nee/Ailoom/issues) before taking work.

### CRM and integration coverage

| Issue                                             | Open work                                       |
| ------------------------------------------------- | ----------------------------------------------- |
| [#55](https://github.com/li4nee/Ailoom/issues/55) | Add a Salesforce CRM setup guide                |
| [#56](https://github.com/li4nee/Ailoom/issues/56) | Add a Microsoft Dynamics 365 CRM setup guide    |
| [#57](https://github.com/li4nee/Ailoom/issues/57) | Add a Zoho CRM setup guide                      |
| [#58](https://github.com/li4nee/Ailoom/issues/58) | Add a Zendesk CRM setup guide                   |
| [#59](https://github.com/li4nee/Ailoom/issues/59) | Add a Freshdesk CRM setup guide                 |
| [#60](https://github.com/li4nee/Ailoom/issues/60) | Add Freshdesk OAuth authorization               |
| [#61](https://github.com/li4nee/Ailoom/issues/61) | Add an opt-in live CRM sandbox smoke workflow   |
| [#62](https://github.com/li4nee/Ailoom/issues/62) | Cover OAuth token refresh for each CRM provider |
| [#63](https://github.com/li4nee/Ailoom/issues/63) | Create Zendesk tickets for opted-in handoffs    |

CRM capabilities have different maturity. The
[provider matrix](integrations/crm-provider-matrix.md) records which contact paths have live
verification, which are beta, and which OAuth or Zendesk case-sync smokes remain outstanding.

### Widget, accessibility, and localization

| Issue                                               | Open work                                                   |
| --------------------------------------------------- | ----------------------------------------------------------- |
| [#65](https://github.com/li4nee/Ailoom/issues/65)   | Add accessibility checks for configured widget interactions |
| [#104](https://github.com/li4nee/Ailoom/issues/104) | Review Spanish widget copy                                  |
| [#105](https://github.com/li4nee/Ailoom/issues/105) | Review French widget copy                                   |
| [#106](https://github.com/li4nee/Ailoom/issues/106) | Review German widget copy                                   |
| [#107](https://github.com/li4nee/Ailoom/issues/107) | Review Portuguese widget copy                               |
| [#108](https://github.com/li4nee/Ailoom/issues/108) | Review Hindi widget copy                                    |
| [#109](https://github.com/li4nee/Ailoom/issues/109) | Explain how to contribute a widget locale                   |
| [#110](https://github.com/li4nee/Ailoom/issues/110) | Explain vision-model requirements for attachments           |
| [#116](https://github.com/li4nee/Ailoom/issues/116) | Cover widget snippet copy feedback in admin tests           |
| [#118](https://github.com/li4nee/Ailoom/issues/118) | Smoke-test non-English widget locales on mobile             |
| [#121](https://github.com/li4nee/Ailoom/issues/121) | Choose a default locale in the widget install screen        |

### Admin, inbox, privacy, and browser tests

| Issue                                               | Open work                                                                |
| --------------------------------------------------- | ------------------------------------------------------------------------ |
| [#66](https://github.com/li4nee/Ailoom/issues/66)   | Make browser-stack ports and Compose project configurable                |
| [#112](https://github.com/li4nee/Ailoom/issues/112) | Update contact-erasure guidance for v0.2.0                               |
| [#113](https://github.com/li4nee/Ailoom/issues/113) | Document agent keyboard shortcuts                                        |
| [#114](https://github.com/li4nee/Ailoom/issues/114) | Cover saved-reply manager create and archive flows                       |
| [#115](https://github.com/li4nee/Ailoom/issues/115) | Cover revoking another staff session                                     |
| [#117](https://github.com/li4nee/Ailoom/issues/117) | Cover visitor block controls in admin tests                              |
| [#120](https://github.com/li4nee/Ailoom/issues/120) | Add saved-reply manager search with safe reorder behavior while filtered |
| [#122](https://github.com/li4nee/Ailoom/issues/122) | Filter inbox conversations that have attachments                         |

### Knowledge, procedures, and file retention

| Issue                                               | Open work                                |
| --------------------------------------------------- | ---------------------------------------- |
| [#67](https://github.com/li4nee/Ailoom/issues/67)   | Add bounded OCR for scanned PDFs         |
| [#111](https://github.com/li4nee/Ailoom/issues/111) | Add a safe first-procedure example       |
| [#119](https://github.com/li4nee/Ailoom/issues/119) | Schedule cleanup for expired attachments |

Issues #104–#122 contain 19 newly opened contributor tasks; 17 were labeled `good first issue` at
this snapshot. The tasks include translations and narrow tests as well as scoped product changes.

## Security and release follow-ups

These remain visible in the release review whether or not they have a dedicated GitHub issue:

- **Caddy `golang.org/x/net`:** the v0.2.0 review found the pinned Caddy dependency below the
  fixed release available at review time. The accepted-risk rationale is limited to the deployed
  static-file, JSON, and SSE routes. Recheck the base image and dependency before each release.
- **Caddy `go-jose/v3`:** the HIGH advisory has no v3 fix in the review. Its described untrusted
  JWK path was assessed as not reachable through the configured deployment routes; keep it in
  monitoring and reassess route changes.
- **API image findings:** Trivy reported one CRITICAL and 75 HIGH findings with no fixed versions
  in the database used for the review. The report documents the affected request paths and does not
  call the image scan clean.
- **SAML browser coverage:** configuration and outbound redirect construction are covered, but a
  complete signed assertion callback browser scenario remains outstanding.
- **Upload expiry:** uploads receive a 30-day expiry timestamp, but scheduled deletion is not wired
  yet. Issue #119 tracks the job and retry behavior.

The exact evidence and caveats are in the
[`v0.2.0 security and release review`](security-review-v0.2.0.md) and
[`CHANGELOG.md`](../CHANGELOG.md). The review reports a successful
`v0.1.0`-to-current upgrade drill and 22 passing browser tests. It also records API unit-test
failures caused by sandbox restrictions; those are not presented as a clean full-suite run.

## Proposed next direction

These are direction-setting themes, not release promises or dated commitments. Multi-channel support
is a future product direction, not a current v0.2.0 capability or an issue with an assigned delivery
date.

1. Validate low-risk customer task flows with pilot teams and strengthen procedure/action quality
   measurement using verified outcomes.
2. Increase the live-verification maturity of CRM and helpdesk integrations before describing beta
   connectors as production-ready.
3. Close documented upload-retention and security follow-ups, and extend browser coverage for
   security-critical paths.
4. Grow a shared maintainer group around the widget, admin/inbox, API/actions, integrations, and
   release/security work.
5. **Expand beyond the website widget to additional support channels.** Evaluate channels such as
   WhatsApp, email, and voice, and bring conversations into the shared inbox where a channel is
   selected for delivery. Before implementation, define a channel adapter contract and decide how
   channel identity, conversation threading, consent, attachments, delivery retries, and handoff
   behavior map to AiLoom's existing visitor and conversation model. Existing SMTP email, Slack
   handoff notifications, signed webhooks, and Zendesk handoff tickets are integrations or
   notifications; they are not full inbound support channels.
6. **Evaluate a hosted offering and billing.** The [original product specification](spec.md#5-roadmap-overview)
   names managed hosting, plans, billing, usage metering, and quotas as a later phase. This would
   be a separate operating model from today's self-hosted product and needs customer and cost
   validation first.
7. **Broaden the tool and integration catalog.** AiLoom already supports read-only HTTP/MCP
   lookups and admin-configured write actions. Future work could add more first-party tools and
   write-capable integrations for common support workflows. Preserve the current controls: scoped
   credentials, fixed schemas and destinations, confirmation or approval where configured,
   idempotency, and independent result verification. Define an integration test and sandbox
   contract before adding providers.

The older [agentic support roadmap proposal](superpowers/plans/2026-12-03-agentic-support-roadmap.md)
describes the original target contract and decomposition. Read it as design history; this file and
the live GitHub issues describe the present status.
