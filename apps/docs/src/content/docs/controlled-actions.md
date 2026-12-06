---
title: Controlled actions
description: Configure fixed, verified write operations for approved support tasks
---

Controlled actions let an approved task change customer-owned data through a fixed HTTPS API
operation. They are separate from [read-only bot tools](/tool-calling/): a model cannot choose an
action URL, HTTP method, credential, header, or arbitrary request body. The server validates the
visitor, checks resource ownership and eligibility, enforces confirmation and approval policy,
executes at most once, and records a receipt only after an independent read-back.

Action definitions are configured at **Bot settings → Actions**. The workspace action switch is
off by default and blocks every action when disabled. An action definition is not itself a chat
tool; a controlled task flow must explicitly select and call it. Never enable an action until the
task has the required identity, eligibility, confirmation, approval, and evaluation gates.

New actions have two starter templates: **SaaS account change** and **Ecommerce order change**.
They are examples for customer-owned APIs, not provider integrations. Replace the example HTTPS
origin, endpoint paths, request bindings, owner fields, eligibility response, and read-back status
with the contract from your own sandbox. The template remains disabled and must pass its read-only
sandbox test before it can be enabled.

## Configure an action

1. Define a stable action name, a description, and bounded typed inputs. The schema rejects unknown
   arguments, duplicate input names, unbounded values, and prototype-sensitive object paths.
2. Pin the write endpoint, HTTP method, one authentication header, request query/body bindings, and
   a resource-owner path. The write endpoint, eligibility endpoint, and verification endpoint must
   use the same origin. Public actions require HTTPS; a private action may use HTTP only when pinned
   to a private egress connection. URL credentials, fragments, cross-origin checks, and
   platform-managed headers are rejected.
3. Configure the eligibility read and independent verification read. Both must return the owner
   field configured for the action. Map only the status values that mean “changed” or “not
   changed,” and allowlist any scalar receipt fields that staff may inspect.
4. Choose a risk tier. High-risk actions require agent approval. Irreversible actions require both
   agent approval and explicit visitor confirmation. Set the per-contact hourly call cap, request
   timeout, and optional numeric value cap.
5. Save disabled, run the action test against synthetic records in a sandbox, and review the
   endpoint and response behavior. The test calls only the eligibility and verification GET
   endpoints; it never sends the configured write request. Credentials are encrypted at rest and
   never returned by the API or written to audit metadata.
6. Enable the action only after its owning task is ready. The workspace switch remains the
   emergency stop for all actions.

Editing the definition or credential creates a new immutable version and disables that version
until it passes the read-only test again. Runs pin their action version, but a changed, archived, or
disabled action cancels a run before a write. Archived actions remain in run and receipt history.

## Visitor identity and ownership

Writes require a verified widget visitor. A host-server signed identity assertion may provide an
immutable external customer ID and verified email. An email one-time code provides only the
verified email. A browser `identify()` call or a customer-entered account, order, or subscription ID
does not establish identity.

Bind the configured owner field to the matching verified identity. The server fills identity-bound
query and body values; visitor input cannot replace those values. Before a write, AiLoom reads the
resource and checks both its owner and its eligibility. It checks the owner again on the independent
read-back before exposing a receipt. A missing or mismatched owner fails closed.

## Confirmation, approval, and receipts

Visitor confirmation is bound to the visitor token, contact, bot, workspace, action run, and pinned
definition version. Agent approval is a workspace-scoped compare-and-swap decision, so only one
approve or reject decision can win. Expired decisions cannot advance a run.

The runtime records a durable idempotency key before calling the provider and forwards that key in
the configured operation. A run is claimed once. After any write response—including a timeout—it
reads the configured status endpoint. A verified receipt requires the configured success status
and a matching owner. A failed read-back or inconclusive status is recorded as `failed` or
`unknown`; AiLoom does not retry the write or claim success from HTTP 2xx alone. Receipts are
immutable and expose only the configured scalar fields.

Action arguments and verified identity are encrypted with the run. Run records, secrets, and
receipts are workspace-scoped and removed when the workspace is deleted. Ordinary logs and audit
metadata do not contain credentials or customer arguments.

## Operations and limits

- The workspace action switch is an emergency stop. Turning it off prevents new runs and stops
  ready runs before they make a write.
- Public destinations use the existing outbound-network policy: HTTPS only, no redirects, private
  network destinations, or workspace platform hosts. See the [private egress agent](/private-egress/)
  guide for fixed-origin access to a customer API inside a private network.
- A timeout or lost response is an ambiguous result. Check the immutable receipt and the upstream
  resource before taking manual action; do not retry the write with a new idempotency key.
- Keep sandbox credentials and synthetic records separate from production. Test representative
  owner mismatches, ineligible resources, duplicate requests, confirmation expiry, approval denial,
  and ambiguous read-back before releasing a task.

This feature does not add native Shopify or Stripe connectors. Use a customer-owned API with a
reviewed fixed origin and operation.
