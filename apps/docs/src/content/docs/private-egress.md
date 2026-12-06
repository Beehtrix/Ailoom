---
title: Private egress agent
description: Route approved actions to customer APIs inside a private network
---

The private egress agent lets a reviewed action reach a customer API that AiLoom's public server
cannot reach. It runs on a host that can reach that API and polls AiLoom over HTTPS. It opens no
inbound port. The agent token authenticates the worker; TLS verifies the AiLoom server.

The server pins each connection to one origin. The agent separately checks every job against a
local connection ID to origin allowlist. Jobs carry the workspace, action ID and immutable action
version. Redirects are rejected. Request and response payloads are encrypted at rest, and the
agent does not log request bodies or credentials.

## Register an agent and connection

As a workspace admin, open **Settings → Enterprise auth → Private egress connectors**:

1. Register an agent. Copy its token when AiLoom displays it; the token cannot be retrieved later.
2. Install the AiLoom API package on a host that can reach the customer API and can connect to the
   AiLoom public URL over HTTPS.
3. Add a connection with the agent, a name, and the exact API origin, for example
   `https://support-api.internal:8443`. Do not add a path, query, username, or password.
4. Start the agent with the token and a local copy of the connection allowlist:

```sh
PRIVATE_EGRESS_API_URL=https://support.example.com \
PRIVATE_EGRESS_TOKEN='egress_<agent-id>_<one-time-secret>' \
PRIVATE_EGRESS_CONNECTIONS_JSON='{"<connection-id>":"https://support-api.internal:8443"}' \
pnpm --filter @app/api private-egress-agent
```

The mapping is local to the agent host. Use a secret manager or a restricted environment file for
the token. Do not add the token to AiLoom's API environment or commit it to source control.
Configure a service manager to restart the process and protect its logs and environment.

The settings page reports whether the agent has polled AiLoom in the last two minutes. Rotate a
token when the agent credential changes. Revoking an agent disables all its connections and
fails queued jobs. Disabling an individual connection cancels queued jobs and prevents future
claims. A job already claimed by the agent may still execute, so use the action's read-back and
handoff rules to resolve an in-flight operation.

## Pin an action to a private connection

Create a reviewed bot action as usual, but set `privateConnectionId` to the connection ID. The
write endpoint, eligibility endpoint, and verification endpoint must share the exact configured
origin. HTTP is accepted only with a private connection; HTTPS is recommended whenever the
internal API supports it. The action editor's test sends read-only checks through the agent and
never sends a write.

The agent worker is scoped to one connection origin and rejects redirects or URLs outside that
origin. Keep the local allowlist consistent with the connection shown in AiLoom. Restrict the
agent host's network route and service account to the customer API it needs. AiLoom cannot inspect
or constrain the destination API's own downstream calls.

## Failure and recovery behavior

- An offline, disabled, or revoked agent makes a request fail closed. Action runs do not report
  success without a separate status read-back.
- Read jobs may be reclaimed after an expired worker lease. Write jobs are never reissued after a
  claim; an interrupted write becomes ambiguous and the action runtime relies on read-back.
- The action's stable idempotency key is forwarded to the customer API. For operations that may be
  retried by the customer or their API infrastructure, the customer endpoint should honor it.
- Agent health and token changes are workspace-audited. Payloads and bearer credentials are not
  included in audit records.

Private egress does not add a generic shell, arbitrary URL, or model-controlled network tool. Only
an enabled action with a pinned connection and tested action version can create a job.
