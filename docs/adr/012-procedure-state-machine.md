# ADR-012: Persisted procedure state machine

Date: 2026-12-08

Status: Accepted

## Context

Support workflows can pause for visitor input, customer confirmation, agent approval, an external
event, or a scheduled follow-up. They may resume after an API or worker restart, and tool side
effects must not be repeated when a step is retried.

## Decision

Represent each procedure execution as a database-backed run with a constrained status, current
step, encrypted variables, version, lease, due times, pending action reference, verification
state, and terminal outcome. `ProcedureRuntimeService` performs transitions through a single
compare-and-swap repository operation on `(workspace_id, run_id, version)` and records transition
events transactionally. Persist resumable states (`running`, `waiting_input`,
`waiting_confirmation`, `waiting_approval`, `waiting_external`, `paused`) and terminal states
(`completed`, `failed`, `cancelled`, `handed_off`). External actions use stable keys derived from
the procedure run and step; bounded retries, leases, and due-job indexes support recovery.

## Consequences

- Runs survive process restarts and concurrent workers cannot silently overwrite a newer state.
- The database is the source of truth; in-memory execution is limited to one bounded transition
  pass before state is committed or a wait is returned.
- The runtime and repository must evolve together when adding a status or transition, and the
  durable event history adds storage and migration work.
