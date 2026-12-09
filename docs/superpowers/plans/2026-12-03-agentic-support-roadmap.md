# Agentic support roadmap: shared platform

> Historical proposal dated 2026-12-03. It records the target design and original work decomposition;
> it is not a current implementation checklist. See the [v0.2.0 product overview](../../project-overview-v0.2.0.md)
> and [dated roadmap/open-work snapshot](../../roadmap-v0.2.0.md) for what shipped and what remains.

## Goal and scope

Turn AiLoom's grounded answer and human handoff product into a support agent that can complete
approved customer tasks and prove the result. The first customers are self-hosting SaaS teams and
ecommerce teams. This plan covers the shared platform, safe customer image/file handling, and
configurable integrations; it excludes new support channels and native Shopify or Stripe
connectors.

The plan is a proposal, not a claim that these features are implemented. The current baselines are
the [tool limits](../../../apps/docs/src/content/docs/tool-calling.md),
[widget identity model](../../../apps/docs/src/content/docs/widget.md),
[evaluation suite](../../../apps/docs/src/content/docs/eval-suite.md),
[outcomes definition](../../../apps/docs/src/content/docs/analytics.md), and
[CRM connector matrix](../../integrations/crm-provider-matrix.md). Existing unrelated worktree
changes should be left alone when this plan is implemented.

## Product contract

An admin defines an allowed task. A visitor requests it. AiLoom verifies the visitor and the
resource they may access, follows a versioned procedure, enforces deterministic policy, obtains
confirmation or human approval where configured, executes an idempotent action, checks the external
result, and records an auditable outcome. If a step fails or times out, the procedure pauses or
hands off with its progress and evidence intact.

Use the existing bot for open-ended knowledge answers. A procedure is selected only for a
configured task. A model may extract intent or fields and phrase replies; server code decides
authorization, eligibility, approval, action arguments, and whether a task is complete.

## Delivery order

| Milestone | Deliverable                                          | Depends on                    | Size |
| --------- | ---------------------------------------------------- | ----------------------------- | ---- |
| A         | Outcome taxonomy and instrumentation                 | Existing conversations/traces | S    |
| B         | Verified visitor identity and protected lookups      | A                             | L    |
| C         | Controlled action runtime                            | B                             | L    |
| D         | Resumable procedures and admin builder               | B, C                          | XL   |
| E         | End-to-end simulations and release gate              | D                             | L    |
| F         | Generic application connector and helpdesk case sync | C, D, E                       | L    |
| G         | Verified outcome reporting and quality monitoring    | A, D, E                       | M    |
| H         | Reviewed improvement loop                            | E, G                          | M    |
| I         | Long-running tasks and follow-up                     | D, F, G                       | L    |
| J         | Enterprise access and private connectivity           | B, C                          | XL   |
| K         | Safe customer image and file handling                | B, D, E                       | L    |

Sizes are relative engineering scope, not delivery dates. Milestones A–E form the critical path
to the first safe task completion pilot. F and G can proceed after the E contract is stable. H,
I, J, and K can be released independently after their dependencies are met.

### A. Define and capture outcomes

- Add distinct states for `answered`, `task_started`, `task_succeeded`, `task_failed`,
  `customer_confirmed`, `human_resolved`, and `unknown`. Record the task/procedure version,
  action receipt, and evidence source where applicable.
- Keep the existing inferred AI-resolution metric under a precise name. It currently accepts
  24-hour inactivity; do not present that as a verified task completion.
- Instrument procedure entry, abandonment, handoff, repeat contact, action failures, time to
  completion, and cost. Keep tenant scope and trace retention intact.
- Establish a small, synthetic pilot set of SaaS and ecommerce tasks and a manual review rubric.

**Done when:** a report distinguishes an answer, an inferred resolution, a customer-confirmed
resolution, and an externally verified completed task. Old reports remain interpretable.

### B. Verify visitor identity and authorize protected data

- Add a host-server signed identity assertion with short expiry, nonce/replay protection,
  workspace/bot audience, and an immutable external customer ID. Exchange it server-side for a
  verified visitor context. An ordinary browser `identify()` call is never sufficient for
  protected lookups or writes.
- Support an email one-time-code path for visitors without a logged-in host application. Bind
  verification to the current visitor session and verified address, with rate limits and expiry.
- Introduce resource authorization at the connector boundary: a lookup must prove that the
  requested account/order/subscription belongs to the verified subject. Never treat a user-entered
  identifier alone as proof.
- Extend read-only tools with server-filled identity bindings and explicit data classifications;
  the model cannot supply or override the bound subject. Preserve existing public lookup behavior.

**Done when:** an anonymous or differently identified visitor cannot retrieve a protected record,
including by guessing its ID, switching conversations, replaying an assertion, or crossing a
workspace boundary. Operators can inspect the verification method and expiry.

### C. Execute controlled write actions

- Create a separate action definition and executor; do not make the current read-only tool
  executor accept writes. Definitions pin the HTTPS destination, method, schema, allowed response
  fields, credential, version, timeout, and risk tier. The model never chooses a URL or headers.
- Support server-side preconditions, allowlisted customer/resource IDs, rate and value caps,
  customer confirmation, optional agent approval, and a workspace kill switch. The highest-risk
  actions require approval; irreversible actions require explicit customer confirmation.
- Persist action attempts and immutable receipts with idempotency keys. On a timeout or ambiguous
  upstream response, read back status before retrying; if the result cannot be established, mark it
  `unknown` and hand off. Never claim success from an HTTP 2xx alone when the connector provides a
  status check.
- Preserve the existing outbound network policy, encrypted secrets, redaction, audit trail, and
  tenant isolation. Action results entering prompts remain untrusted and projected through an
  allowlist.

**Done when:** duplicate visitor messages, worker retries, stream reconnects, and approval races
cannot cause a duplicate change. A denied or expired approval cannot execute an action. Every
customer-visible success has a matching receipt and verification result.

### D. Build resumable procedures

- Add bot-scoped, versioned procedures with trigger rules, typed variables, and bounded steps:
  collect, read, condition, confirm, approve, act, verify, hand off, and finish. Keep authoring
  readable in the admin; require explicit references to enabled tools/actions and knowledge.
- Persist a procedure run independently of the chat transcript. Store current step, safe variables,
  effective version, verification status, pending approval, deadline, and terminal outcome. Use
  compare-and-swap transitions so concurrent messages do not advance a run twice.
- Let a visitor interrupt with a side question and resume the same task. Permit a single active
  task per conversation initially. Make cancellation and human takeover explicit terminal or
  paused transitions. Carry progress and relevant evidence into the existing inbox.
- Add draft/publish/restore, version diff, role checks, audit events, and a per-bot emergency
  disable control. New runs use the published version; existing runs retain their pinned version
  unless an admin explicitly migrates or cancels them.

**Done when:** a procedure survives process restarts, reconnects, and multi-turn interruptions;
its next step is deterministic and visible to staff. Unsupported or missing inputs lead to a
question or handoff, never guessed action arguments.

### E. Test full task flows before publication

- Extend the evaluation suite with simulated visitors that exchange multiple turns with the
  real orchestrator, using synthetic connector fixtures. Assert procedure selection, identity
  gate, policy decisions, action calls, terminal state, and the final customer message.
- Cover negative cases: wrong customer, unverified visitor, changed mind, ineligible resource,
  approval denial, duplicate delivery, timeout, stale action version, provider failure, and
  handoff. Add replay of redacted production failures into editable test cases.
- Add a procedure/action publication gate and baseline comparison. No evaluation run contacts a
  live write endpoint. Permit an audited owner override only for a failed quality threshold, not
  for identity or authorization invariants.

**Done when:** the first pilot procedure passes a documented scenario suite and a mutation that
removes an identity, confirmation, or eligibility check makes the suite fail.

### F. Connect customer systems and helpdesk cases

- Ship a generic application connector with one fixed API origin per connection, reviewed read
  and write operations, explicit resource ownership checks, field projection, connection test,
  sandbox fixtures, and operator runbook. Offer templates for a SaaS account change and an
  ecommerce order change using customer-owned APIs. These are templates, not native Shopify or
  Stripe integrations.
- Extend one existing helpdesk CRM adapter to create/update a case for handoff, attach a safe
  summary and task status, store the external case ID, and ingest status changes. Keep AiLoom's
  conversation as the source of truth until reconciliation is proven.
- Use the existing outbox for delivery and reconciliation. Define conflict rules, retries,
  pagination, credentials, and deletion behavior. Validate the connector against a real sandbox
  account before calling it supported.

**Done when:** a test customer task can read, change, and verify state through the generic API;
an unresolved task appears as a linked case in the selected helpdesk and updates without
duplicate cases.

### G. Report verified outcomes and monitor quality

- Show task starts, verified completions, confirmed resolutions, failures, unknown results,
  intervention rate, repeat-contact rate, completion time, and cost per verified completion by
  procedure, action, bot, and release version. Display denominators and sample sizes.
- Flag safety failures, elevated action errors, low simulation pass rates, and unusual handoff or
  repeat-contact changes. Let operators drill from a metric to appropriately redacted traces and
  action receipts.
- Provide a periodic review queue for sampled completed tasks and failures, with human scoring
  and reasons. Avoid treating an LLM judge alone as proof that an external action succeeded.

**Done when:** an operator can identify which procedure version caused a rise in failed tasks and
inspect the affected runs without seeing secrets or another workspace's data.

### H. Turn failures into reviewed improvements

- Semantically group unresolved questions, failed procedures, and repeated handoffs, while
  allowing operators to inspect examples and correct grouping mistakes.
- Suggest a knowledge edit, procedure edit, or new simulation from a reviewed failure. All
  suggestions remain drafts until an owner/admin reviews and publishes them through the relevant
  gate. Link the resulting change to later outcome trends.
- Add a clear feedback path from an agent's correction or customer complaint to the test suite,
  so a fixed failure becomes a regression case.

**Done when:** a real failure can be traced to a reviewed change and rerun as a passing test;
unreviewed generated suggestions cannot alter live behavior.

### I. Continue tasks beyond one conversation

- Add a durable task/case record that can wait for a webhook, external status change, deadline,
  or human decision. Record each step and next due action; use worker scheduling, idempotency,
  and suppression when the task is already complete or cancelled.
- Let agents resume or finish the task from the inbox. Support proactive follow-up through the
  existing permitted delivery surfaces only, with explicit contact preferences and opt-out.
- Define a maximum lifetime, retry budget, and escalation rule for every long-running task.

**Done when:** a pending task resumes after worker restart, reacts once to duplicate external
events, and stops follow-up after completion, cancellation, or opt-out.

### J. Enterprise access and private connectivity

- Add MFA for staff accounts, then OIDC/SAML SSO and SCIM provisioning with tested role mapping,
  deprovisioning, break-glass access, and audit events. Keep workspace authorization in Postgres.
- Add an operator-managed private connector/egress agent for APIs that are inaccessible from the
  AiLoom server's public network policy. Authenticate the agent mutually, pin destinations and
  action versions, constrain outbound data, and expose health/revocation controls.
- Document deployment, key rotation, threat model, and disaster recovery. Verify revocation and
  tenant boundaries before enabling production writes over private connectivity.

**Done when:** disabling a staff identity blocks access promptly, role sync cannot grant more
access than configured, and a private connector cannot reach unapproved services or execute an
unapproved action.

### K. Safely process customer uploads

- Accept bounded image and document uploads through the existing widget. Validate file signatures,
  size, page count, and allowed formats on the server; store blobs with workspace-scoped keys and
  retention metadata. Keep uploads separate from knowledge-base ingestion and never treat file
  content as trusted instructions.
- Scan files before use, extract only task-relevant fields with a bounded parser or vision provider,
  and show the visitor what was extracted before it can affect a protected lookup or action. Identity
  and resource ownership still come from the verified host assertion or email verification flow.
- Redact or avoid persisting raw extracted content in traces, audit records, and handoff summaries.
  Enforce tenant isolation, signed download access, deletion on conversation/workspace retention
  expiry, and explicit consent for sensitive documents.
- Add synthetic upload cases to the scenario suite, including malformed files, oversized files,
  prompt-injection text in images/documents, ambiguous extraction, and cross-tenant access.

**Done when:** an uploaded receipt or screenshot can supply a visitor-confirmed field to a procedure,
while malformed or untrusted content cannot bypass identity, eligibility, or approval checks and
operators can delete the upload with its conversation.

## First pilot and release gates

Pilot one low-risk SaaS task and one low-risk ecommerce task through the generic connector.
Prefer reversible changes with a reliable read-back endpoint. Each must include identity,
eligibility, explicit confirmation, execution, independent verification, and human fallback.
Choose the exact tasks with pilot customers; invoice resend and unfulfilled address change are
candidate examples, subject to each customer's API and policy.

For each milestone: update shared schemas, API, admin/widget UI where relevant, migration and
upgrade path, audit and privacy behavior, docs, and seeded demo. Use focused unit tests for pure
policy; integration tests with real Postgres for state transitions, retries, tenant isolation, and
outbox behavior; browser tests for confirmation and handoff. Run the repository's required CI,
database migration check, and an operator review of the pilot trace before release. Live provider
smokes use synthetic records and separate sandbox accounts.

Do not publish a write action until A–E are complete for that action. Require an explicit human
review of the pilot before widening its audience. Expansion is based on verified completion,
failure and repeat-contact data rather than the existing inactivity-based resolution figure.
