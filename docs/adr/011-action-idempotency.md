# ADR-011: Durable idempotency for customer actions

Date: 2026-12-08

Status: Accepted

## Context

An action can change a customer’s account through a remote API. Requests can be retried after
timeouts, browser reconnects, worker restarts, or an ambiguous remote response. Retrying with a
new action run could duplicate an irreversible effect. A local database transaction cannot make
the remote service and AiLoom commit atomically.

## Decision

Create a durable action run before delivery and require a caller-supplied idempotency key scoped
to the workspace and action. Store a canonical request hash with the run: a retry with the same
key and arguments returns the existing run; reusing the key with different arguments conflicts.
Serialize creation by workspace and action, enforce a unique database constraint, and forward the
same key to the downstream action endpoint. Persist encrypted arguments and explicit pending
confirmation, pending approval, ready, processing, and terminal states. Confirmation and approval
expire after their configured windows.

## Consequences

- Retries within AiLoom converge on one durable run and downstream providers can deduplicate with
  the forwarded key.
- A timeout after a remote side effect remains an unknown outcome unless the remote endpoint
  supports idempotency or a later receipt resolves it; database uniqueness alone cannot promise
  exactly-once external execution.
- Run records, request hashes, encrypted payloads, approvals, and receipts are auditable without
  exposing raw arguments in logs.
