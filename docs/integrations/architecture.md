# CRM connections: setup and data flow

AiLoom's native CRM connectors send **contact identity updates** and, when explicitly configured,
limited AI-generated conversation context to HubSpot, Pipedrive, and Intercom. Zendesk can also
create a private ticket for a handoff and receive an authenticated shared-secret status callback when case sync is
enabled. AiLoom remains the source of truth for its contacts, conversations, and task outcomes.
Other event types still use the separate signed-webhook feature and customer-built receiver.

The provider matrix distinguishes offline contract coverage from live verification. HubSpot,
Pipedrive, and Intercom each have a recorded live contact delivery through AiLoom using a manual
service or workspace token. The OAuth redirect path is implemented but has not been live-tested
against a provider app.

## 1. Connect a CRM account

An instance operator first registers an OAuth app with the CRM provider and configures its
client ID and secret in the AiLoom instance's `CRM_OAUTH_CLIENTS` setting. The app's registered
callback URL must match this pattern exactly:

```text
https://support.example.com/v1/integrations/oauth/callback/<provider>
```

The admin then opens **Workspace → Settings → Integrations**, selects a provider, enters a
connection name and any required tenant URL, and chooses **Continue with OAuth**. The form's
scope field is an audit note for manually entered credentials; OAuth uses the connector's
least-privilege default scopes. Some provider apps also require the operator to configure those
permissions in the provider's developer console.

```mermaid
sequenceDiagram
  actor Admin
  participant UI as AiLoom admin
  participant API as AiLoom API
  participant DB as PostgreSQL
  participant CRM as CRM authorization server

  Admin->>UI: Choose provider and Continue with OAuth
  UI->>API: POST OAuth start (workspace, provider, name, return URL)
  API->>DB: Store state hash, admin, workspace, provider, expiry
  API-->>UI: Provider authorization URL
  UI->>CRM: Redirect browser to consent screen
  Admin->>CRM: Sign in and approve contact access
  CRM-->>API: Redirect to callback with code and state
  API->>DB: Verify and consume one-time state
  API->>CRM: Exchange code server-to-server
  CRM-->>API: Access token, refresh token, expiry, account metadata
  API->>DB: Store connection and AES-GCM encrypted tokens
  API-->>UI: Redirect to the original settings page
```

The callback does not trust a workspace ID or return URL from the provider. It uses a
cryptographically random state value, stores only its SHA-256 hash, expires it after ten minutes,
and consumes it once. The callback exchanges the code on the API server; the browser never
receives the access token, refresh token, or client secret. Provider client secrets stay in the
instance environment, and workspace tokens are encrypted at rest.

AiLoom supports the authorization-code flow for HubSpot, Salesforce, Dynamics 365, Zoho,
Pipedrive, Zendesk, and Intercom. Freshdesk currently uses its API-key flow. Private-app or
self-hosted token entry remains available in the form for providers that support it. A configured
OAuth client is required before its redirect button can start.

The callback records the integration as active. **Test connection** then makes a read/health
request to the provider. It proves the saved credential can reach the provider; it does not write
a contact. Access tokens with expiry and refresh tokens are refreshed server-side before they
expire. If refresh is rejected, the connection moves to **Reauthentication required**.

## 2. Send an identified contact update

The host application should identify a signed-in visitor through the widget API only after its
own authentication check:

```js
await AiloomChat.identify({
  externalId: currentUser.id,
  email: currentUser.email,
  name: currentUser.name,
});
```

AiLoom updates that workspace-scoped contact and writes a versioned `contact.updated` event in
the same PostgreSQL transaction. If the transaction rolls back, the event does too. Anonymous
`contact.created` events have no provider identity and are skipped by native connectors until the
visitor is identified.

```mermaid
flowchart LR
  Host[Host app confirms signed-in customer] --> Identify[AiloomChat.identify]
  Identify --> API[Widget API]
  API --> Tx{PostgreSQL transaction}
  Tx --> Contact[(Contact update)]
  Tx --> Event[(Transactional CRM event outbox)]
  Event --> Poll[Worker outbox poller claims leased rows]
  Poll --> Queue[pg-boss durable job]
  Queue --> Processor[Integration event processor]
  Processor --> Scope{Active connection in this workspace?}
  Scope -->|No| Skip[Skip or hold delivery]
  Scope -->|Yes, contact event| Adapter[Provider-specific contact connector]
  Scope -->|Zendesk handoff with case sync| Handoff[Reconcile or create private ticket]
  Handoff --> Case[Store external ticket ID]
  Case --> Callback[Authenticated Zendesk status callback]
  Callback --> History[Update delivery history only]
  Adapter --> Safe[safeFetch outbound URL and response limits]
  Safe --> CRM[CRM contact API]
  CRM --> Result[Store status, HTTP code, timing, external ID]
  Result --> Mapping[(Contact-to-CRM external link)]
  Result --> Admin[Recent CRM events in Integrations settings]
```

The worker checks the transactional outbox about once per second, leases committed events, and
places them on **pg-boss**, which is backed by PostgreSQL. The worker processor loads the event,
selects active integrations belonging to that workspace, and invokes each provider adapter. The
adapter translates AiLoom's normalized identity into that provider's request, calls it through
`safeFetch`, and returns the CRM record ID. AiLoom stores the delivery result and, when it has
both AiLoom and provider IDs, a workspace-scoped mapping for the contact sidebar.

The default native CRM payload is intentionally small: email and name, with a provider-specific
source ID only where supported. Optional context sync is disabled unless the operator maps custom
fields during connection. On conversation close, a job uses the bot's configured chat model to
summarize up to 32 recent completed visitor, AI, and agent messages and estimate interaction
quality, lead temperature (`hot`, `mild`, `cold`, or `unknown`), and buyer type. Weak evidence maps
to `unknown`. The model call counts against the bot's configured spend cap and produces a trace.
The CRM receives its normal identity fields plus only the mapped context values; the CRM-only event
is excluded from customer webhooks. The conversation transcript, private agent notes, prompts, RAG
source chunks, traces, and model requests are not sent to the CRM. Replayed events use
provider-specific matching/upsert
behavior; see the provider matrix for each match strategy and its limits on idempotency guarantees.

To enable context sync, create custom contact/person fields in the CRM and enter their internal
keys in the optional context mapping fields when connecting. HubSpot expects property internal
names, Pipedrive expects custom field API keys, and Intercom expects custom attribute names. Map
only the fields the CRM account has created and that operators want populated.

```mermaid
sequenceDiagram
  actor Agent
  participant API as AiLoom API
  participant Queue as PostgreSQL / pg-boss
  participant Model as Bot-configured chat model
  participant CRM as Mapped CRM connector
  Agent->>API: Close conversation
  API->>Queue: Queue only when context fields are mapped
  Queue->>API: Load up to 32 recent completed messages
  API->>Model: Generate summary and evidence-based labels
  Model-->>API: Summary, quality, temperature, buyer type
  API->>Queue: Record CRM-only contact update
  Queue->>CRM: Send configured custom fields
```

## 3. Zendesk handoff case sync

Zendesk case sync is opt-in when a connection is created. It requires a separate random callback
secret and manual credentials with `users:read`, `users:write`, `tickets:read`, and `tickets:write`.
The form encrypts this secret with the provider credentials and exposes only a callback URL after
the connection is saved. The callback is a public machine endpoint authenticated by the secret in
`x-ailoom-case-secret`; it is exempt from browser CSRF checks only because the callback verifies
that credential before updating a delivery.

For each `handoff.requested` event, the Zendesk adapter first looks up tickets by the AiLoom
conversation ID stored in Zendesk's `external_id`. If one match exists, it reuses the ticket. If no
match exists, it creates one private ticket with an internal-only note, an optional requester
identified by a verified email, a bounded summary, and a link back to AiLoom. Multiple matches stop delivery for manual
reconciliation. The outbox event ID is also sent as Zendesk's idempotency key; the lookup protects
retries after Zendesk's idempotency cache expires. Configure the status webhook using the
[Zendesk case-sync runbook](zendesk-case-sync.md).

The callback updates only the linked integration delivery's external status and timestamp. It
does not close, reopen, or otherwise mutate the AiLoom conversation. Staff continue to work from
AiLoom's inbox until a later reconciliation design proves which system may own conversation state.

## 4. Native CRM versus outbound webhooks

Native CRM delivery and signed webhooks consume the same transactional event stream, but they
are separate integrations. Native CRM adapters currently accept `contact.created` and
`contact.updated`. Webhooks can subscribe to the broader event set, including handoff and
conversation events, then translate those events into tickets, cases, or timeline activities in
an external automation or middleware service.

```mermaid
flowchart TD
  Outbox[Committed AiLoom event] --> Worker[pg-boss worker]
  Worker --> CRMBranch{Native CRM connection}
  CRMBranch -->|contact.created or contact.updated| ContactAdapter[Contact adapter]
  ContactAdapter --> CRM[(CRM contact/person)]
  Worker --> HookBranch{Webhook subscriptions}
  HookBranch -->|Selected event types| Sign[Sign versioned payload with HMAC]
  Sign --> Receiver[Customer middleware or automation service]
  Receiver --> Ticket[Optional customer-built CRM ticket/action]
```

Native CRM adapters receive contact events, and Zendesk additionally receives handoff events only
when case sync is enabled. A configured customer webhook can also receive `handoff.requested`; your
receiver can create a separate ticket or case through its own integration. Webhook signatures must
be verified against the exact raw request body and timestamp.

## Delivery checks and limitations

- A successful **Test connection** is a provider read/health check, not a contact write.
- A **Delivered** event means the provider returned a successful HTTP response. AiLoom stores the
  returned CRM object ID, but does not read the record back to prove the provider persisted every
  field.
- `401`/`403` during CRM delivery require reauthorization; rate limits, timeouts, and provider
  server errors retry through pg-boss. Permanent provider rejections are recorded for inspection.
- **Recent CRM events** displays attempts, HTTP status, duration, sanitized error codes, and any
  returned object ID. It is separate from webhook delivery history.
- All eight providers currently have offline fake-transport contract tests. HubSpot, Pipedrive,
  and Intercom have recorded live contact deliveries using manual credentials rather than OAuth.
  A successful OAuth setup for one provider does not certify other providers.

## Implementation map

- [OAuth start and callback](../../apps/api/src/modules/integrations/integration-oauth.controller.ts)
- [OAuth state, code exchange, and token refresh](../../apps/api/src/modules/integrations/oauth-flow.service.ts)
- [Workspace connection and delivery lifecycle](../../apps/api/src/modules/integrations/integrations.service.ts)
- [Transactional outbox and job processor](../../apps/api/src/modules/integrations/outbox.service.ts)
- [Outbox polling and leasing](../../apps/api/src/modules/integrations/outbox-polling.service.ts)
- [Provider contract and registry](../../apps/api/src/modules/integrations/connectors/connector.ts)
- [Provider verification matrix](./crm-provider-matrix.md)
- [Zendesk case-sync runbook](./zendesk-case-sync.md)
- [CRM live verification record](./crm-verification.md)
- [Widget identity API](../../apps/docs/src/content/docs/widget.md)
