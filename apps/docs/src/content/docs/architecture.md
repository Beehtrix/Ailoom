---
title: Architecture
description: System architecture and key decisions
---

AiLoom is a monorepo with a NestJS API, Postgres-backed job queue, pgvector knowledge base, and a Vite admin SPA, all behind Caddy on a single origin.

For the release-specific product inventory, deployment responsibilities, current limitations, and
maintainer reading path, see the [v0.2.0 product and architecture overview](https://github.com/li4nee/Ailoom/blob/main/docs/project-overview-v0.2.0.md)
and the [maintainer documentation index](https://github.com/li4nee/Ailoom/blob/main/docs/README.md).

## Runtime topology

| Component                   | Responsibility                                                                                                                         |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Caddy `web` image           | Terminates TLS, serves the static admin bundle, and routes API and widget traffic on the public origin.                                |
| NestJS API                  | Handles admin and visitor requests, authentication, workspace authorization, chat orchestration, retrieval, and event fan-out.         |
| Worker                      | Runs durable background jobs for knowledge ingestion, email, integrations, retention, and procedure deadlines.                         |
| PostgreSQL 18 with pgvector | Stores tenant data, knowledge vectors, pg-boss jobs, and PostgreSQL live-event notifications.                                          |
| Optional services           | Model providers, SMTP/Resend email, ClamAV, local or object file storage, CRM/helpdesk APIs, and a customer-side private egress agent. |

The deployment has separate API and worker processes but one database-backed source of truth. It
does not require Redis or a separate vector database. The [system overview](#system-overview)
diagram shows the primary deployment; [self-hosting](/self-hosting/) documents operator setup.

## Code organization

| Path                                          | Main responsibility                                                              |
| --------------------------------------------- | -------------------------------------------------------------------------------- |
| `apps/api`                                    | NestJS API and worker, domain modules, provider adapters, migrations, and seeds. |
| `apps/admin`                                  | React and Vite workspace administration SPA.                                     |
| `apps/docs`                                   | This Astro Starlight operator and maintainer documentation site.                 |
| `packages/widget`                             | Preact visitor widget, distributed under MIT.                                    |
| `packages/shared`                             | Zod schemas, API contracts, event types, and shared types.                       |
| `packages/eslint-config`, `packages/tsconfig` | Shared lint and TypeScript configuration.                                        |

The repository is a strict pnpm workspace orchestrated by Turborepo. API modules expose public
surfaces through their `index.ts`; shared contracts belong in `packages/shared`. Workspace-scoped
repositories and database-backed authorization enforce tenant boundaries.

## Repository layout

![Repository structure](/assets/repo-structure.svg)

## Provider layer

All AI traffic flows through the `Llm` service, which is the only importer of the Vercel AI SDK (ADR-003).

![Provider layout](/assets/providers-layout.svg)

## Module layout

![Module map](/assets/module-map.svg)

## System overview

![System overview](/assets/system-overview.svg)

The overview diagrams show the core deployment. Supporting workflows add three explicit data
paths: visitor attachments pass through the API and required malware scanner before going to the
configured local or remote file store; controlled actions use pinned API operations with approval
and read-back checks; and a private egress agent polls over HTTPS to reach customer APIs on a
private network without opening an inbound port. OIDC/SAML and SCIM connect workspace access to
the configured identity provider. See [Customer uploads](/customer-uploads/),
[Controlled actions](/controlled-actions/), [Private egress](/private-egress/), and
[Enterprise authentication](/enterprise-auth/) for the trust boundaries and configuration.

## Visitor chat request

![Chat pipeline](/assets/chat-pipeline.svg)

Every visitor turn enters `ChatOrchestrator`, which composes five stages and owns cancellation and
terminal routing:

1. **Prechecks** validates the visitor session, message, conversation, bot state, spend controls,
   handoff intent, and any active procedure. It can stop early or return a handoff/procedure result.
2. **Retrieval** applies configured query rewriting and model selection, then retrieves only
   workspace-scoped knowledge.
3. **Tool loop** prepares the configured bounded read-only tools and limits their execution.
4. **Generation** streams the response, applies fallback and link rules, and runs configured answer
   verification.
5. **Persistence** stores messages, citations, traces, usage, and notifications, or commits a
   terminal handoff or abort outcome.

The model helps interpret and phrase; server code enforces identity, ownership, approval, argument
validation, endpoints, and success conditions. See [Tool calling](/tool-calling/),
[Answer verification](/answer-verification/), and [Controlled actions](/controlled-actions/).

## Ingestion pipeline

![Ingestion pipeline](/assets/ingestion-pipeline.svg)

The API records knowledge sources and queues jobs. The worker fetches or reads a source, extracts
and normalizes text, hashes it to skip unchanged content, chunks and embeds changes, then switches
the active version atomically. Retrieval filters by workspace, source version, and embedding model.
See [Knowledge freshness](/knowledge-freshness/) and the [evaluation suite](/eval-suite/).

## Controlled task execution

Admins define versioned procedures and fixed action destinations, request schemas, ownership rules,
preconditions, and verification reads. A run persists every guarded transition and may wait for
visitor input, customer confirmation, agent approval, or an external result. Before a write, the
runtime rechecks authorization, action version, policy, and the workspace stop control. It sends a
stable idempotency key once, reads back the external state, and records a verified receipt. An
ambiguous timeout remains unknown until it can be reconciled; it is not blindly retried. Private
destinations use a registered egress agent that polls over HTTPS and opens no inbound port. See
[Procedures](/procedures/), [Controlled actions](/controlled-actions/), and
[Private egress](/private-egress/).

## Upload processing

Visitor attachments are opt-in per bot. The primary, fallback, and economy chat models must all
support the required image input before the option can be enabled. The API checks file size and
signature, scans the upload with ClamAV, stores opaque keys outside the public web root, and
authorizes every download. Scanner failure rejects the upload. OCR runs locally and presents a
bounded text preview for visitor review. Scheduled deletion at the configured 30-day expiry is
still tracked in [issue #119](https://github.com/li4nee/Ailoom/issues/119). See
[Customer uploads](/customer-uploads/) and [Data handling](/data-handling/).

## Live events and background jobs

Database writes publish workspace events through PostgreSQL `LISTEN`/`NOTIFY`; each API process
forwards permission-filtered events over Server-Sent Events to the relevant agent inbox or visitor
conversation. `pg-boss` stores durable work in PostgreSQL and the worker executes it. The design
avoids a separate Redis service while keeping ingestion, retention, email, and integrations out of
the request process. See [Agent productivity](/agent-productivity/) and [Backups](/backups/).

## Trust boundaries

- Access JWTs identify the user; current workspace membership and role are checked in the database.
- Visitor-provided IDs do not establish identity or ownership. Protected customer tasks need a
  verified host assertion or email code.
- Retrieved knowledge, visitor uploads, tool results, and model output are untrusted input.
- Actions use admin-reviewed schemas and fixed destinations. Outbound requests pass through an
  explicit URL, DNS, redirect, timeout, and size policy.
- Credentials are encrypted at rest and excluded from normal API responses, logs, and audit
  metadata. File downloads require workspace and conversation authorization.
- The application does not export product telemetry or phone home; operators control configured
  connections to model, email, CRM, storage, and scanning services.

See [Security](/security/), [Enterprise authentication](/enterprise-auth/), and the
[v0.2.0 security review](https://github.com/li4nee/Ailoom/blob/main/docs/security-review-v0.2.0.md).

## Module structure

![Module layout](/assets/module-layout.svg)

## Admin layout

![Admin layout](/assets/admin-layout.svg)

## Widget layout

![Widget layout](/assets/widget-layout.svg)

## Key decisions

| Decision                                  | ADR     |
| ----------------------------------------- | ------- |
| TypeORM with strict migration discipline  | ADR-001 |
| pg-boss over BullMQ                       | ADR-002 |
| Vercel AI SDK, no LangChain               | ADR-003 |
| Single origin via Caddy                   | ADR-004 |
| SSE over WebSockets                       | ADR-005 |
| Vector column with per-dimension indexes  | ADR-006 |
| Short-lived JWT + DB-backed authorization | ADR-007 |
| Admin as static Vite SPA                  | ADR-008 |
| Split licensing (AGPL/MIT)                | ADR-009 |
| Built-in local embedding model            | ADR-010 |
| Durable action idempotency                | ADR-011 |
| Persisted procedure state machine         | ADR-012 |
| Controlled outbound HTTP                  | ADR-013 |
| Upload storage and malware scanning       | ADR-014 |
| Node-SAML service-provider implementation | ADR-015 |

See [Architecture decisions](/architecture-decisions/) for concise rationales and trade-offs for all
15 accepted records. The full ADRs are indexed in the repository's
[ADR index](https://github.com/li4nee/Ailoom/blob/main/docs/adr/README.md). See
[Product status and roadmap](/product-status/) for shipped features, detailed small improvements,
known limitations, and longer-term directions.
