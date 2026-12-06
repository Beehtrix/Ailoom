---
title: Frequently Asked Questions
description: Frequently asked questions about self-hosting and using AiLoom
---

## General

### What is AiLoom?

AiLoom is a self-hosted AI customer support platform with a shared human inbox. It answers from your knowledge, can start specifically configured customer tasks through reviewed APIs, and hands conversations to your team when a person is needed. You run it on your own infrastructure and choose hosted or local model providers.

### Is AiLoom production-ready?

AiLoom is a public beta and is suitable for evaluation and self-hosting. It is still pre-1.0, so
APIs, configuration, and the database schema can change between `0.x` releases. Before a
production deployment, review the [launch checklist](https://github.com/li4nee/ailoom/blob/main/docs/launch-checklist-v0.1.0.md)
and test backups, upgrades, email delivery, and your chosen model providers on your own
infrastructure.

### What does it cost to run?

There is no platform fee. Budget for hosting, any model APIs you use, and optional services such as email delivery, CRM access, malware scanning, or external file storage. Local models and local file storage can avoid some provider charges, but still use your infrastructure.

## Self-hosting

### What are the minimum host requirements?

2 vCPU / 4 GB RAM is recommended. A 2 GB host works if you disable the built-in local embeddings with `LOCAL_EMBEDDINGS=false` and use an external embedding provider.

### Do I need Redis or a separate vector database?

No. AiLoom uses a single PostgreSQL 18 database with pgvector for vectors, pg-boss for background jobs, and LISTEN/NOTIFY for real-time updates. Redis is not required.

### Can I run it fully offline / with local models?

Yes. Ollama is supported via an optional compose profile (`--profile ollama`), and the built-in `bge-small-en-v1.5` embedding model runs in-process after its model files are downloaded once.

## Data and backups

### Where is data stored?

PostgreSQL stores relational data, vectors, job state, and upload metadata. File contents use the configured storage backend: local disk, AWS S3 or an S3-compatible service such as Cloudflare R2 or MinIO, or Cloudinary. See [Customer uploads](/customer-uploads/) for provider setup and the [data handling guide](/data-handling/) for what leaves your instance.

### How do I back up and restore?

Use `deploy/scripts/backup.sh` and `deploy/scripts/restore.sh`. The scripts include the local file volume; if you use S3-compatible storage or Cloudinary, back up and restore those objects separately. See [Backups and restore](/backups/), including the restore drill checklist.

### Is my data private?

You control the instance, but data can leave it when you configure external services. Model and integration calls send the fields needed for those operations; S3-compatible storage or Cloudinary receives uploaded file bytes when selected; email and malware-scanning services process their respective content. Private egress sends a pinned action request from the registered agent to your API host. Review the [data handling guide](/data-handling/) and each provider's terms and retention controls.

### What happens when I connect a CRM?

AiLoom sends one-way contact updates and, for supported providers, compact conversation context
only to fields an admin maps. Zendesk can also create a private handoff ticket. Native CRM sync
does not send the full transcript, prompts, traces, credentials, or hidden instructions. See the
[integrations guide](/integrations/).

## AI and knowledge

### Which models can I use?

OpenAI, Anthropic, Google (Gemini), Groq, Mistral, Ollama, and generic OpenAI-compatible endpoints for chat. OpenAI, Google, Ollama, and the built-in local model support embeddings.

### Can I switch the embedding model after adding knowledge?

Yes. Changing a bot's `embedding_model` triggers a re-embed job (`pending_embedding_model`), then atomically swaps the current version. See [Architecture](/architecture/).

### Why did the AI say it doesn't know?

If no knowledge chunk passes the retrieval threshold, the bot answers with its configured `fallback_message` or offers a handoff to a human, depending on `no_answer_behavior`. Unanswered questions surface in the admin usage page so you can improve your knowledge base.

### Can AiLoom change customer data?

Admins can configure a controlled action for a specific operation on a customer-owned API. Each action has fixed endpoints and schemas, eligibility and ownership checks, customer confirmation, optional agent approval, idempotency, and read-back verification. It is separate from read-only HTTP and MCP tools. A private egress agent can reach a customer API that is not publicly accessible. AiLoom does not provide arbitrary model-selected URLs or general-purpose account access. See [Controlled actions](/controlled-actions/) and [Private egress](/private-egress/).

### Can visitors attach files?

Yes. The widget accepts supported document and image types up to the configured size limit. A reachable ClamAV scanner is required; uploads fail closed if scanning is unavailable. Image OCR runs locally, and extracted text is shown to the visitor for review before it can be sent as a message. See [Customer uploads](/customer-uploads/).

## Accounts and access

### What roles exist?

Owner, admin, and agent. Owners manage workspace ownership, members, and credentials. Admins manage bots, knowledge, and prompts. Agents handle conversations and handoffs. See the [permission matrix](https://github.com/li4nee/ailoom/blob/main/docs/spec.md#permission-matrix-phase-1) in the original specification.

### Can staff use MFA, SSO, or SCIM?

Staff can enroll in TOTP multi-factor authentication. Workspace admins can configure OIDC or SAML sign-in and SCIM user provisioning; federation role mapping can grant `admin` or `agent`, while `owner` stays under AiLoom control. See [Staff authentication](/security/staff-authentication/) and [Enterprise authentication](/enterprise-auth/).

### Can I invite teammates?

Yes. Workspace owners and admins invite members by email; the invitee signs up through an email link.
