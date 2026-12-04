---
title: Zendesk handoff case sync
description: Connect AiLoom handoffs to private Zendesk tickets and receive status updates
---

Zendesk case sync is optional. When enabled, AiLoom creates a private Zendesk ticket for a
conversation handoff, stores the ticket ID, and records status callbacks in delivery history.
AiLoom remains authoritative for its conversation and task state. Zendesk is still marked beta
until a live sandbox verification is recorded.

## Connect

Use a Zendesk test instance and manually supplied credentials with users:read, users:write,
tickets:read, and tickets:write. Ticket read access lets AiLoom reconcile a ticket before a
retry; ticket write access creates the handoff ticket. Generate a random callback secret of at
least 32 characters and enter it in **Zendesk case status callback secret** when connecting. The
secret is encrypted and cannot be viewed again after connection.

The OAuth redirect currently creates contact-only connections. Use **Connect** with a Zendesk
token when enabling case sync.

## Configure status callbacks

After connecting, copy the callback URL shown on the Zendesk integration card. In Zendesk, create
an HTTPS webhook with a custom x-ailoom-case-secret header that contains the same secret. Send
this JSON body:

{
"caseId": "{{ticket.id}}",
"status": "{{ticket.status}}",
"updatedAt": "{{ticket.updated_at}}"
}

Create a trigger that sends the webhook when status changes on a ticket tagged ailoom. AiLoom
accepts new, open, pending, hold, solved, and closed. It rejects bad credentials, unsupported
statuses, unknown ticket IDs, and callbacks for another workspace. Replayed or stale callbacks
cannot move the status backward.

## What gets sent

AiLoom first looks up a Zendesk ticket by the conversation ID saved in external_id. It reuses a
single match, creates a ticket when none exists, and stops if multiple tickets match. The create
request also uses Zendesk's Idempotency-Key header. The private note contains a bounded task
summary and a reference to the AiLoom conversation; it does not contain a transcript, prompt,
credential, or unverified visitor email address.

Status callbacks update the external status in **Recent CRM events** only. They do not close the
AiLoom conversation or mark a procedure complete. See the [full operator runbook](https://github.com/li4nee/ailoom/blob/main/docs/integrations/zendesk-case-sync.md)
for reconciliation, secret rotation, and sandbox release checks.
