# AiLoom: the complete product walkthrough

Narrator: Kokoro `af_heart` · speed 0.95

## 01 · Keep the whole conversation

**Visual:** THE CUSTOMER OUTCOME.

A customer asks a simple question: can I return an item after thirty days? A support system should do more than produce plausible text. It should answer from your approved policy, show its source, and bring in a person when evidence is not enough. AiLoom connects those moments in one workflow on infrastructure your team operates.

## 02 · One support workflow

**Visual:** VISITOR · AGENT · OPERATOR.

AiLoom is for teams that want AI assistance without giving up their inbox, model choices, or control over customer data. A visitor asks in your website widget. The assistant searches approved help content and answers with citations. If the evidence is not enough, it can use a configured fallback or offer a handoff. An agent continues the same thread, while admins inspect the answer and change the rules.

## 03 · Host it on one machine

**Visual:** SELF-HOSTED · DOCKER COMPOSE.

The supported deployment starts on one Docker Compose host. Caddy is the public entry point and handles HTTPS. Behind it are the admin app, a NestJS API, a worker, and PostgreSQL with pgvector. PostgreSQL also runs the job queue, so this topology needs no separate Redis or vector database. Ollama is optional. The hosting guide recommends two CPU cores and four gigabytes of memory.

## 04 · From source to first chat

**Visual:** SETUP IN A FEW STEPS.

From source, clone the repository, copy the environment template, generate secrets, and start the production Compose stack. The first account becomes the instance admin. Create a workspace and bot, copy the widget snippet from its Install tab into your site, and allow that site origin. The browser widget needs no model secret. Node and pnpm are used for source development; Compose runs the deployed services.

## 05 · Bring your own model key

**Visual:** YOUR PROVIDER · YOUR CREDENTIAL.

Bring your own key means your team supplies its model-provider credential. In the admin, add a workspace credential for OpenAI, Anthropic, Gemini, Groq, Mistral, Ollama, or a compatible endpoint. Test it, then assign a chat model and a separate embedding model to the bot. The built-in local embedder needs no provider key. AiLoom encrypts saved credentials at rest with A E S two hundred fifty six G C M, using the host's encryption keys, and never shows them again. Provider billing and terms remain yours.

## 06 · Prepare knowledge and test evidence

**Visual:** SOURCES → RETRIEVAL → ANSWER.

Add the support material the assistant may use: web pages, a sitemap, files, or text. When indexing is ready, test real customer questions. Retrieval can combine semantic vector and PostgreSQL full-text search, fuse results, and optionally rerank them. Query rewriting and answer verification are configurable, not guarantees. Evaluations compare changes against the same cases. A trace shows the passages and scores behind an answer, plus its model, prompt version, usage, latency, and estimated cost.

## 07 · Shape the visitor experience

**Visual:** REAL WIDGET · ADMIN-DEFINED CONTENT.

Install the widget script on a site you control. In the admin, shape its welcome with cards and links, add quick replies, and configure a support form with allowed fields, required flags, and validation. These are admin-defined content, not model actions. Visitors can browse, ask a question, or submit only the information your form requests. Origin and identity settings control which site can use the widget.

## 08 · Hand off without a reset

**Visual:** AI RESPONSE → SHARED INBOX.

When knowledge does not support an answer, the assistant can use the configured fallback, ask a question, or offer a person instead of inventing a policy. The customer stays in the same chat. A handoff enters the shared inbox with its context; an agent takes it, adds private notes, and replies in that thread. Availability and business-hours rules shape the next step.

## 09 · Route work to available agents

**Visual:** PRESENCE · CAPACITY · TARGETS.

Admins define working hours, agent presence, automatic assignment, and open-conversation capacity. Assignment follows the workspace strategy; agents can also take work from the shared queue. Response and resolution targets can vary by priority. These controls make handoff an operated support process, while external on-call and workforce systems remain separate.

## 10 · Keep tools inside admin limits

**Visual:** READ ONLY · FIXED DESTINATION · SCOPED FIELDS.

For a narrow lookup, an admin can configure a fixed HTTPS GET endpoint or select one reviewed read-only tool on a remote M C P server. The admin controls destination, bounded inputs, and which output fields the model may see. The model cannot invent a URL or perform a write action. Calls have size, time, and count limits. If a tool times out or returns unusable data, AiLoom marks it unavailable and can continue with a fallback or handoff. AiLoom is an outbound M C P client, not an M C P server.

## 11 · Connect CRM contacts deliberately

**Visual:** IDENTITY → OUTBOX → CONTACT UPDATE.

CRM setup starts at Workspace Settings, Integrations. Choose a connector and name it. For a private app, enter its contact-scoped credential. For OAuth, the instance operator registers the provider app and configures its client details and exact callback URL on the AiLoom host. Then authorize the intended CRM account. Test connection checks access; it does not write a contact. For delivery, your site first verifies the person, then calls the widget identify method with verified fields. AiLoom records the contact change and outbox event together. A worker sends the mapped fields and records success or retry status. HubSpot, Pipedrive, and Intercom have live delivery checks through AiLoom. Salesforce, Dynamics, Zoho, Zendesk, and Freshdesk are still beta. No provider OAuth flow has been live-tested.

## 12 · Choose exactly what CRM receives

**Visual:** CONTACT SYNC · OPTIONAL MAPPED CONTEXT.

Native CRM sync is contact-only by default: name, email, and provider-specific identity fields. Optional context is available for HubSpot, Pipedrive, and Intercom after an admin maps destination fields. On close, it can send a generated summary and selected classifications. It does not send transcripts, private notes, prompts, or traces. Native connectors do not import records or create tickets, deals, or timeline activities. For broader events, use signed webhooks and your own middleware. AiLoom remains the source of truth for conversations.

## 13 · Learn from every support outcome

**Visual:** INSPECT → EVALUATE → PUBLISH → REVIEW.

The operating loop is inspect, evaluate, publish, and review. Traces explain individual outcomes. Evaluation datasets compare retrieval or answer changes against known cases, including grounding, citations, latency, and cost. Operators can draft, evaluate, publish, or roll back prompts. Usage, feedback, and knowledge-gap reports reveal repeat questions and missing coverage. The team decides what to improve; AiLoom does not silently publish policy changes.

## 14 · Know what data moves

**Visual:** OPERATOR-OWNED DATA AND CONTROLS.

Because AiLoom is self-hosted, operators control the database, uploads, logs, backups, providers, and retention. Optional controls redact common email, phone, payment-card, and credential patterns before new messages go to AI or tool providers. Detection can miss obfuscated values, and old stored messages are not rewritten. Traces may contain prompts, retrieved content, and customer context, so restrict access. Protect the encryption keys in backups. A general contact export and erasure workflow across databases, backups, and providers is not available yet.

## 15 · A capable public beta

**Visual:** WHAT IS SHIPPED · WHAT IS NEXT.

AiLoom is a public beta, still pre-one-point-zero. It suits support teams and developers who can run their infrastructure, review data flows, and validate integrations with test accounts. It is not managed cloud or a proven large-scale deployment. One API instance is supported because rate limits and some live-update state are in memory. Before expanding scale, documented gaps include shared rate-limit state, realtime fan-out, and multi-instance testing. CRM live and OAuth verification also remains incomplete. The long-term direction is customer-owned models, grounded answers, human support, and inspectable controls in one stack.

## 16 · Grounded answers. Human support. Your control.

**Visual:** AILOOM · SELF-HOSTED CUSTOMER SUPPORT.

If that is the support workflow you want to operate, start with the self-hosting guide, connect one model and one knowledge source, then test the full customer journey in a staging workspace. AiLoom gives you the tools to keep that journey visible and under your team's control.
