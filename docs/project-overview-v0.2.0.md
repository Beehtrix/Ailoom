# AiLoom product and architecture overview — v0.2.0

**Status snapshot:** 2026-12-09 · **Release:** [`v0.2.0`](../CHANGELOG.md) · **Project stage:** public beta, pre-1.0

This is the current maintainer-oriented overview of AiLoom: its product direction, shipped scope,
system shape, important boundaries, and the documents that describe each area in detail. The
feature guides remain authoritative for operator behavior; the accepted ADRs remain authoritative
for architectural decisions. The dated open-work snapshot is in the [roadmap](roadmap-v0.2.0.md).

## Product direction

AiLoom is a self-hosted AI customer-support platform for SaaS and ecommerce teams. It grounds
answers in a team's own support knowledge, gives agents a shared inbox, and supports specifically
configured customer tasks with identity and ownership checks, confirmation, optional human
approval, and independent result verification.

The product contract is: **an admin defines an allowed task; AiLoom verifies the visitor and
resource, follows a versioned procedure, enforces server-side policy, obtains required
confirmation or approval, performs the configured action once, verifies the external result, and
records an auditable outcome.** When a step is uncertain or cannot complete, it pauses or hands the
conversation to a person with its progress intact. The model helps interpret and phrase; server
code decides authorization, eligibility, approval, arguments, and success.

The product is designed for operators who want control over hosting, customer data, model
providers, and the external operations an assistant may perform. It is not a managed hosting
service. AiLoom remains a 0.x public beta; APIs, configuration, and schema may change between
releases.

## People and their responsibilities

| Role                      | Main responsibilities                                                                                                     |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| Operator                  | Runs the deployment, database, storage, backups, upgrades, email, malware scanner, and model-provider connections.        |
| Workspace owner           | Controls workspace ownership, members, roles, credentials, and deletion.                                                  |
| Workspace admin           | Configures bots, knowledge, prompts, models, procedures, actions, integrations, and workspace policies.                   |
| Agent                     | Reviews and replies to conversations, handles handoffs, and can approve actions when policy requires it.                  |
| Visitor                   | Uses the embedded widget, supplies consent and verified identity where required, confirms tasks, and can ask for a human. |
| Contributor or maintainer | Improves a package or product area under the repository's contribution, review, security, and licensing rules.            |

Authorization is workspace-scoped. Current access and enterprise-auth details are in the
[staff authentication](../apps/docs/src/content/docs/security/staff-authentication.md) and
[enterprise authentication](../apps/docs/src/content/docs/enterprise-auth.md) guides.

## What is in v0.2.0

This inventory summarizes shipped areas. Exact configuration, limits, provider maturity, and
operational caveats live in the linked guides and the [release changelog](../CHANGELOG.md).

### Deployment and model providers

- Docker Compose deployment with Caddy as the public entry point, an API process, a worker, and
  PostgreSQL 18 with pgvector. PostgreSQL also backs jobs and live event fan-out; Redis and a
  separate vector database are not required.
- The admin SPA, API, and widget are served through one public origin.
- Hosted chat providers include OpenAI, Anthropic, Google Gemini, Groq, Mistral, Ollama, and
  OpenAI-compatible endpoints. Embeddings can use supported hosted providers or built-in local
  models. Provider and local-model setup is in the [provider guides](../apps/docs/src/content/docs/providers/index.md).
- Operators can choose local storage, S3-compatible storage, or Cloudinary for customer files.
  Backups and upgrade behavior are covered by the [operations guides](../apps/docs/src/content/docs/backups.md)
  and [upgrade guide](../apps/docs/src/content/docs/upgrades.md).

### Knowledge-grounded answers

- Ingest text, documents, and web sources into versioned knowledge. The worker extracts, normalizes,
  hashes, chunks, embeds, and atomically publishes new document versions.
- Retrieval supports hybrid search, optional reranking and query rewriting, source citations,
  fallback behavior, and answer verification.
- Admins can inspect traces, retrieval evidence, token use, latency, and estimated cost; evaluate
  changes with offline scenarios; manage prompt releases; and review unanswered questions and
  knowledge gaps.
- See [knowledge freshness](../apps/docs/src/content/docs/knowledge-freshness.md),
  [answer verification](../apps/docs/src/content/docs/answer-verification.md),
  [evaluation](../apps/docs/src/content/docs/eval-suite.md), and
  [tool calling](../apps/docs/src/content/docs/tool-calling.md).

### Visitor widget

- Embeddable chat with source citations, feedback, handoff, welcome cards, quick replies, bounded
  forms, and six widget locales: English, Spanish, French, German, Portuguese, and Hindi.
- Visitor identity can remain anonymous for public support. Protected lookups and writes require a
  verified host assertion or email one-time code; browser-provided identity text alone is not proof.
- Visitors can upload supported documents and images when the bot allows attachments and its
  configured chat models support the required image input. Uploads require a working malware
  scanner; image OCR runs locally and extracted text is shown for visitor review.
- See the [widget](../apps/docs/src/content/docs/widget.md) and
  [customer uploads](../apps/docs/src/content/docs/customer-uploads.md) guides.

### Shared human support workflow

- Workspace inbox with assignment, presence, routing capacity, priorities, tags, search, saved
  replies, internal notes, notifications, bulk actions, keyboard shortcuts, conversation export,
  and agent file attachments.
- Business-hour and agent-availability-aware handoff messaging; response and resolution targets;
  configurable idle close; visitor blocks; contact-data erasure; and transcript email on close.
- Optional AI handoff summaries and agent-requested reply suggestions remain drafts for an agent to
  review and send.
- See [agent productivity](../apps/docs/src/content/docs/agent-productivity.md) and
  [analytics](../apps/docs/src/content/docs/analytics.md).

### Configured customer tasks

- Admin-authored, versioned procedures support bounded steps, persisted runs, simulation before
  publication, pause/resume, visitor confirmation, agent approval, cancellation, and handoff.
- Actions pin destinations, methods, schemas, credentials, ownership fields, eligibility checks,
  response projections, and verification reads. The model cannot invent an endpoint or make an
  arbitrary write.
- Action runs use durable idempotency, one-time guarded transitions, a workspace emergency stop,
  immutable receipts, and independent read-back. Ambiguous outcomes remain `unknown`; they are not
  reported as success or blindly retried.
- A private egress agent polls over HTTPS and can relay an enabled action to a pinned customer API
  on a private network without opening an inbound port.
- See [procedures](../apps/docs/src/content/docs/procedures.md),
  [controlled actions](../apps/docs/src/content/docs/controlled-actions.md),
  [private egress](../apps/docs/src/content/docs/private-egress.md), and
  [task-quality metrics](agentic-task-quality.md).

### Integrations, identity, privacy, and operations

- CRM contact integrations exist for HubSpot, Salesforce, Dynamics 365, Zoho, Pipedrive, Zendesk,
  Intercom, and Freshdesk. Their maturity is mixed: consult the
  [provider matrix](integrations/crm-provider-matrix.md) before relying on a live connection.
  Zendesk also has an opt-in private handoff-ticket path. Signed webhooks and Slack incoming
  handoff notifications are supported.
- Staff can use TOTP MFA, OIDC or SAML sign-in, and SCIM provisioning with constrained role
  mapping. Sensitive values can be redacted before model and tool calls. Retention jobs cover
  sessions, conversations, traces, and notifications; contact erasure and workspace purge are
  implemented. Scheduled deletion for 30-day upload expiry remains open in [issue #119](https://github.com/li4nee/Ailoom/issues/119).
- See [integrations](../apps/docs/src/content/docs/integrations.md),
  [security](../apps/docs/src/content/docs/security.md),
  [data handling](../apps/docs/src/content/docs/data-handling.md), and
  [backups](../apps/docs/src/content/docs/backups.md).

## System architecture

### Runtime topology

| Component                  | Responsibility                                                                                                                 |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Caddy `web` image          | TLS and single-origin routing; serves the static admin bundle and proxies API/widget requests.                                 |
| NestJS API                 | Admin and widget HTTP routes, authentication and authorization, chat stages, request-time retrieval, and live-event fan-out.   |
| Worker                     | Executes pg-boss jobs for ingestion, CRM/webhook delivery, email, retention, procedure deadlines, and other asynchronous work. |
| PostgreSQL 18 + pgvector   | Relational source of truth, tenant-scoped records, vectors, pg-boss state, and LISTEN/NOTIFY.                                  |
| Optional external services | Configured model providers, email delivery, ClamAV, file storage, CRM/helpdesk APIs, and a private egress agent.               |

The [system overview diagram](assets/system-overview.svg) shows the main deployment. The
application does not export product telemetry or phone home; operators control configured external
connections and their data policies.

### Code organization

- `apps/api`: NestJS API, worker, domain modules, providers, database migrations and seeds.
- `apps/admin`: React and Vite admin SPA.
- `apps/docs`: Astro Starlight operator documentation.
- `packages/widget`: Preact embed widget; MIT licensed.
- `packages/shared`: Zod schemas, API contracts, event types, and shared types.
- `packages/eslint-config` and `packages/tsconfig`: shared development configuration.

The repository is a strict pnpm workspace using Turborepo. API modules expose public surfaces
through their `index.ts`; cross-module code uses service interfaces rather than reaching into
another module's repository or entity internals. Shared contracts belong in `packages/shared`.
Tenant repositories and workspace-scoped authorization keep persisted customer data separated.

### Important request and event flows

**Visitor chat:** the widget sends a visitor message to the API. The API validates origin, visitor
session, message bounds, conversation ownership, bot state, spend controls, handoff intent, and any
active procedure. Eligible turns flow through five explicit stages:

1. `PrechecksStage` validates the turn, loads the bot/prompt/history, and handles early stop,
   handoff, or procedure outcomes.
2. `RetrievalStage` rewrites the query when configured, chooses models, and retrieves scoped
   knowledge.
3. `ToolLoopStage` prepares and bounds the configured read-only tool loop.
4. `GenerationStage` streams the answer, applies fallback and link policy, and performs configured
   answer verification.
5. `PersistenceStage` commits messages, citations, traces, usage, audit/realtime notifications, or
   terminal handoff/abort outcomes.

`ChatOrchestrator` owns stage composition, abort/cancellation, and terminal routing. See
[`apps/api/src/modules/chat`](../apps/api/src/modules/chat/) and the
[chat pipeline diagram](assets/chat-pipeline.svg).

**Knowledge ingestion:** the API records a source and queues work. The worker fetches or reads it,
extracts and hashes content, skips unchanged versions, chunks and embeds changes, and atomically
switches the current version.

**Controlled task:** a persisted procedure run advances through guarded states. The action runtime
checks identity, ownership, eligibility, current action version, and policy before a one-time
write; it reads back the external state before emitting a verified receipt. Private destinations
use the registered egress route. Human handoff preserves task progress.

**Live updates:** writes notify PostgreSQL inside their transaction. API processes listen for
workspace events and deliver permission-filtered SSE updates to admins and the owning visitor.
`pg-boss` runs durable asynchronous work without a separate Redis service.

### Security and data boundaries

- Access JWTs carry identity, while current membership and role checks are database-backed.
  Refresh sessions are opaque, hashed, rotated, and revocable.
- Visitor assertions and email verification establish the limited identity required for protected
  resources. User-supplied IDs do not establish resource ownership.
- Retrieved content, visitor uploads, tool results, and model output remain untrusted. Actions use
  server-validated schemas and fixed endpoints; provider/tool network requests pass through the
  configured outbound policy.
- Secrets are encrypted at rest and excluded from ordinary DTOs, logs, and audit metadata.
- File content is stored separately from knowledge ingestion, malware-scanned before use, and
  downloaded only through authorized application routes.
- `docs/security-review-v0.2.0.md` records the release security assessment and outstanding image
  findings. Do not summarize it as a clean image scan.

## Architecture decision records

All accepted decisions are indexed in [`docs/adr/README.md`](adr/README.md). The current records
include database/ORM and job choices, model-provider architecture, single-origin delivery, SSE,
vector storage, authorization, licensing, and the later action, procedure, egress, upload, and SAML
decisions.

## Release evidence and limits

The [`v0.2.0 security and release review`](security-review-v0.2.0.md) and
[`CHANGELOG.md`](../CHANGELOG.md) record the release and checks actually run. The review records
22 passing browser tests and a successful upgrade drill from v0.1.0. It also records
sandbox-restricted API unit tests and unresolved Trivy image findings. CRM provider verification is
mixed, and the signed SAML callback does not yet have a full browser scenario.

The product does not ship a managed cloud service, native Shopify or Stripe connectors, or inbound
customer support channels beyond the website widget, or a broad native write-capable tool catalog.
Existing email, Slack, and Zendesk features provide notifications or handoff integrations, not full
channel adapters. AiLoom already has guarded admin-configured write actions; broadening the native
tool and integration catalog is a future direction. Expanding to inbound channels such as
WhatsApp, email, and voice is also a future direction, not a v0.2.0 commitment. The current open
work and proposed next direction are in the [roadmap snapshot](roadmap-v0.2.0.md).

## Maintainer reading path

1. This overview, then [`CONTRIBUTING.md`](../CONTRIBUTING.md).
2. The accepted [ADR index](adr/README.md) and focused feature guides linked above.
3. [`CHANGELOG.md`](../CHANGELOG.md) for shipped release history and
   [`roadmap-v0.2.0.md`](roadmap-v0.2.0.md) for open work.
4. [`docs/security-review-v0.2.0.md`](security-review-v0.2.0.md) and
   [`SECURITY.md`](../SECURITY.md) for security reporting and review context.
