# Zendesk handoff case sync runbook

Zendesk case sync is an opt-in extension of the existing Zendesk contact connection. It creates a
private Zendesk ticket when AiLoom emits the first handoff for a conversation, then records
Zendesk status changes in the integration delivery history. AiLoom remains authoritative for
conversation status and task outcomes.

## Requirements

- Use a Zendesk sandbox or test instance until this connector has completed a recorded live smoke.
- Connect with a manually supplied Zendesk token that has users:read, users:write,
  tickets:read, and tickets:write. Case sync needs ticket read access to reconcile an existing
  ticket after a retry and ticket write access to create one.
- Generate a random callback secret with at least 32 characters. Enter it in **Zendesk case status
  callback secret** when connecting. AiLoom encrypts the secret and never returns it after saving.
- Do not enable transcript sharing or copy private notes into the Zendesk ticket. The ticket note
  is private and contains only a bounded summary, task status, and the AiLoom conversation ID.

## Configure Zendesk status callbacks

1. Connect Zendesk in **Workspace → Settings → Integrations** using the token and callback secret.
2. Copy the **Zendesk case status callback** URL from the saved integration card.
3. In Zendesk, create an HTTPS webhook that sends JSON to that URL. Add the custom header
   x-ailoom-case-secret with the same callback secret.
4. Use this JSON body:

   {
   "caseId": "{{ticket.id}}",
   "status": "{{ticket.status}}",
   "updatedAt": "{{ticket.updated_at}}"
   }

5. Add a Zendesk trigger that calls this webhook when the ticket status changes and the ticket has
   the ailoom tag. AiLoom validates the ticket ID, status, timestamp, shared secret, workspace,
   integration, and matching delivery record. Duplicate or out-of-order updates are accepted but do
   not create duplicate audit entries or move the status backward.
6. Confirm the external status and timestamp appear under **Recent CRM events** in AiLoom.

The endpoint is a machine callback, so it does not use browser CSRF headers. The shared secret is
its request credential. Store that value only in Zendesk's secret/header configuration and AiLoom's
encrypted integration credential. Do not place it in the URL or a ticket body.

## Delivery and reconciliation

Before creating a ticket, AiLoom queries Zendesk for the conversation ID stored in the ticket's
external_id and inspects at most the first 100 matches. One matching ticket is reused; no match
creates a ticket; multiple matches or a further page stop delivery for manual reconciliation.
AiLoom also sends the outbox event ID in Zendesk's
Idempotency-Key header. The read-before-create check handles retries after Zendesk's two-hour
idempotency window.

If a delivery is failed or skipped, inspect its sanitized reason before replaying. Do not manually
create a second ticket until searching the Zendesk ticket list by the AiLoom conversation ID. A
case status callback updates delivery history only. It does not close an AiLoom conversation or
mark a procedure complete.

To rotate a callback secret, create a replacement Zendesk webhook/header, disconnect the old AiLoom
integration, and connect it again with the new secret. Update the Zendesk webhook URL to the new
integration callback URL, test a sandbox status change, then remove the old webhook. Disconnecting
also deletes the old encrypted provider credentials.

Disconnecting does not delete Zendesk tickets. Remove or retain those records using your Zendesk
retention policy.

## Sandbox release check

- Trigger two handoff requests for one conversation; confirm a single Zendesk ticket is linked.
- Deliver the same status callback twice, then an older callback; confirm the status does not
  regress and only one status-change audit event is recorded.
- Send a callback with a bad secret, unknown ticket, another workspace's integration ID, malformed
  timestamp, and unsupported status; confirm each is rejected without changing delivery history.
- Confirm the Zendesk ticket comment is private and excludes transcripts, prompts, credentials,
  and unverified visitor-provided email addresses.
- Confirm Zendesk's status does not change AiLoom's conversation state.

Zendesk remains beta until a real sandbox account passes these checks and the result is recorded in
[CRM connector verification](crm-verification.md). This feature does not add Shopify or Stripe
connectors; use the generic customer-owned API action templates for those systems.
