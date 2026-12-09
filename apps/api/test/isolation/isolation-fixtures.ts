// SPDX-License-Identifier: AGPL-3.0-only
import { sha256Hex } from '../../src/common/crypto';
import { newId } from '../../src/common/ids';
import type { WorkspaceId } from '../../src/db/ids';
import type { TestApp } from '../helpers/app';
import { createUser } from '../helpers/factories';

/** Two workspaces with one owner each; B's session cookies. Built by `buildIsolationContext`. */
export interface IsolationContext {
  t: TestApp;
  wsA: WorkspaceId;
  userA: { id: string };
  wsB: WorkspaceId;
  userB: { id: string };
  cookiesB: string[];
  ids: Record<string, string>;
}

/** A bot with its own credentials, inserted directly: fixtures that need a parent use it. */
async function insertBot(t: TestApp, wsA: WorkspaceId): Promise<string> {
  const credentials = await t.ds.query<{ id: string }[]>(
    `INSERT INTO provider_credentials (workspace_id, provider, label)
     VALUES ($1, 'mock', 'Isolation chat'), ($1, 'mock', 'Isolation embed')
     RETURNING id`,
    [wsA],
  );
  const [chat, embed] = credentials.map((row) => row.id);
  const rows = await t.ds.query<{ id: string }[]>(
    `INSERT INTO bots (workspace_id, name, public_key, chat_credential_id, chat_model,
                       embedding_credential_id, embedding_model, embedding_dim)
     VALUES ($1, 'Isolation bot', $2, $3, 'mock-chat', $4, 'mock-embed', 384)
     RETURNING id`,
    [
      wsA,
      `pk_live_isolation_${wsA.slice(0, 8)}_${Math.random().toString(36).slice(2, 8)}`,
      chat,
      embed,
    ],
  );
  const id = rows[0]?.id;
  if (id === undefined) throw new Error('insertBot: insert returned no id');
  return id;
}

/**
 * Keyed by route param name (`botId`, `credentialId`, …; `workspaceId` is built in). Each
 * fixture creates the resource in workspace A and returns its id; the suite then requests it
 * as a member of workspace B and expects 404.
 */
export const ISOLATION_FIXTURES: Record<string, (ctx: IsolationContext) => Promise<string>> = {
  /** An agent of workspace A. */
  userId: async ({ t, wsA }) => {
    const { user } = await createUser({ ds: t.ds }, { email: `agent-${wsA}@example.com` });
    await t.ds.query(
      "INSERT INTO memberships (workspace_id, user_id, role) VALUES ($1, $2, 'agent')",
      [wsA, user.id],
    );
    return user.id;
  },
  /** A provider credential of workspace A (the mock provider needs no secret). */
  credentialId: async ({ t, wsA }) => {
    const rows = await t.ds.query<{ id: string }[]>(
      `INSERT INTO provider_credentials (workspace_id, provider, label)
       VALUES ($1, 'mock', 'Isolation') RETURNING id`,
      [wsA],
    );
    const id = rows[0]?.id;
    if (id === undefined) throw new Error('credentialId fixture: insert returned no id');
    return id;
  },
  /** A bot of workspace A, with its own chat and embedding credentials in that workspace. */
  botId: async ({ t, wsA }) => insertBot(t, wsA),
  /** A contact in workspace A; used by contact erasure isolation checks. */
  contactId: async ({ t, wsA }) => {
    const rows = await t.ds.query<{ id: string }[]>(
      'INSERT INTO contacts (workspace_id, email) VALUES ($1, $2) RETURNING id',
      [wsA, `visitor-${wsA}@example.com`],
    );
    const id = rows[0]?.id;
    if (id === undefined) throw new Error('contactId fixture: insert returned no id');
    return id;
  },
  /** A published procedure owned by the workspace A bot. */
  procedureId: async ({ t, wsA, userA, ids }) => {
    const botId = ids['botId'];
    if (botId === undefined) throw new Error('procedureId fixture: botId fixture must run first');
    const config = {
      name: 'Isolation procedure',
      description: 'A procedure used to verify workspace isolation.',
      deadlineMinutes: 1_440,
      triggerPhrases: ['isolation procedure'],
      variables: [],
      knowledgeSourceIds: [],
      steps: [{ type: 'finish', message: 'Isolation procedure complete.' }],
    };
    const procedureRows = await t.ds.query<{ id: string }[]>(
      `INSERT INTO bot_procedures (workspace_id, bot_id, name, published_version, enabled)
       VALUES ($1, $2, $3, 1, true) RETURNING id`,
      [wsA, botId, config.name],
    );
    const procedureId = procedureRows[0]?.id;
    if (procedureId === undefined) throw new Error('procedureId fixture: insert failed');
    await t.ds.query(
      `INSERT INTO bot_procedure_versions
         (workspace_id, bot_id, procedure_id, version, state, config, created_by)
       VALUES ($1, $2, $3, 1, 'published', $4::jsonb, $5)`,
      [wsA, botId, procedureId, JSON.stringify(config), userA.id],
    );
    return procedureId;
  },
  /** A disabled tool attached to the workspace A bot. */
  toolId: async ({ t, wsA, ids }) => {
    const botId = ids['botId'];
    if (botId === undefined) throw new Error('toolId fixture: botId fixture must run first');
    const definition = {
      name: 'lookup_status',
      description: 'Look up a public status.',
      useWhen: 'When a status is requested.',
      neverUse: 'For private customer data.',
      failureBehavior: 'Say the status is unavailable.',
      enabled: false,
      endpoint: 'https://status.example.test/lookup',
      authHeaderName: null,
      inputs: [],
      query: [],
      responseFields: [
        { path: 'status', name: 'status', description: 'Public status.', visibleToVisitor: true },
      ],
      timeoutMs: 5_000,
      maxCalls: 1,
      testArguments: {},
    };
    const rows = await t.ds.query<{ id: string }[]>(
      `INSERT INTO bot_tools (workspace_id, bot_id, name, definition)
       VALUES ($1, $2, $3, $4::jsonb) RETURNING id`,
      [wsA, botId, definition.name, JSON.stringify(definition)],
    );
    const id = rows[0]?.id;
    if (id === undefined) throw new Error('toolId fixture: insert returned no id');
    return id;
  },
  /** A controlled action attached to the workspace A bot. */
  actionId: async ({ t, wsA, ids }) => {
    const botId = ids['botId'];
    if (botId === undefined) throw new Error('actionId fixture: botId fixture must run first');
    const definition = {
      name: 'isolation_action',
      description: 'An action used to verify workspace isolation.',
      enabled: false,
      endpoint: 'https://api.example.test/actions/update',
      method: 'PATCH',
      authHeaderName: null,
      inputs: [
        {
          name: 'recordId',
          description: 'Record identifier.',
          type: 'string',
          required: true,
          maxLength: 80,
        },
      ],
      query: [
        { source: 'input', parameter: 'record_id', input: 'recordId' },
        { source: 'identity', parameter: 'customer_id', field: 'externalId' },
      ],
      body: [],
      resourceOwner: { path: 'record.customer_id', identityField: 'externalId' },
      precondition: {
        endpoint: 'https://api.example.test/actions/eligibility',
        query: [{ source: 'input', parameter: 'record_id', input: 'recordId' }],
        resourceOwner: { path: 'record.customer_id', identityField: 'externalId' },
        eligiblePath: 'record.status',
        eligibleValue: 'eligible',
      },
      verification: {
        endpoint: 'https://api.example.test/actions/status',
        query: [{ source: 'input', parameter: 'record_id', input: 'recordId' }],
        resourceOwner: { path: 'record.customer_id', identityField: 'externalId' },
        statusPath: 'record.status',
        succeededValues: ['updated'],
        notAppliedValues: ['eligible'],
        receiptFields: [],
      },
      riskTier: 'low',
      requiresCustomerConfirmation: true,
      requiresAgentApproval: false,
      callsPerHour: 5,
      valueInput: null,
      maxValue: null,
      timeoutMs: 5_000,
    };
    const rows = await t.ds.query<{ id: string }[]>(
      `INSERT INTO bot_actions (workspace_id, bot_id, name, definition, version)
       VALUES ($1, $2, $3, $4::jsonb, 1) RETURNING id`,
      [wsA, botId, definition.name, JSON.stringify(definition)],
    );
    const id = rows[0]?.id;
    if (id === undefined) throw new Error('actionId fixture: insert failed');
    await t.ds.query(
      `INSERT INTO bot_action_versions (workspace_id, bot_id, action_id, version, definition)
       VALUES ($1, $2, $3, 1, $4::jsonb)`,
      [wsA, botId, id, JSON.stringify(definition)],
    );
    return id;
  },
  /** A private egress agent belonging to workspace A. */
  agentId: async ({ t, wsA }) => {
    const id = newId();
    await t.ds.query(
      `INSERT INTO private_egress_agents (id, workspace_id, name, token_hash, token_suffix)
       VALUES ($1, $2, 'Isolation agent', $3, '12345678')`,
      [id, wsA, sha256Hex(`isolation-${id}`)],
    );
    return id;
  },
  /** A private egress connection belonging to the workspace A agent fixture. */
  connectionId: async ({ t, wsA, ids }) => {
    const agentId = ids['agentId'];
    if (agentId === undefined)
      throw new Error('connectionId fixture: agentId fixture must run first');
    const id = newId();
    await t.ds.query(
      `INSERT INTO private_egress_connections (id, workspace_id, agent_id, name, origin)
       VALUES ($1, $2, $3, 'Isolation connection', 'https://api.example.test')`,
      [id, wsA, agentId],
    );
    return id;
  },
  /** A prompt version owned by the bot fixture. */
  versionId: async ({ t, wsA, userA }) => {
    const botId = await insertBot(t, wsA);
    const rows = await t.ds.query<{ id: string }[]>(
      `INSERT INTO prompt_versions (workspace_id, bot_id, version, system_prompt, created_by)
       VALUES ($1, $2, 1, 'Isolation prompt', $3) RETURNING id`,
      [wsA, botId, userA.id],
    );
    const id = rows[0]?.id;
    if (id === undefined) throw new Error('versionId fixture: insert returned no id');
    return id;
  },
  /** An evaluation dataset attached to the bot fixture. */
  datasetId: async ({ t, wsA }) => {
    const botId = await insertBot(t, wsA);
    const rows = await t.ds.query<{ id: string }[]>(
      `INSERT INTO eval_datasets (workspace_id, bot_id, name) VALUES ($1, $2, 'Isolation eval') RETURNING id`,
      [wsA, botId],
    );
    const id = rows[0]?.id;
    if (id === undefined) throw new Error('datasetId fixture: insert returned no id');
    return id;
  },
  /** A reviewed-improvement group attached to the bot fixture. */
  groupId: async ({ t, wsA, ids }) => {
    const botId = ids['botId'];
    if (botId === undefined) throw new Error('groupId fixture: botId fixture must run first');
    const rows = await t.ds.query<{ id: string }[]>(
      `INSERT INTO support_improvement_groups (workspace_id, bot_id, issue_type, label)
       VALUES ($1, $2, 'unanswered_question', 'Isolation issue group') RETURNING id`,
      [wsA, botId],
    );
    const id = rows[0]?.id;
    if (id === undefined) throw new Error('groupId fixture: insert failed');
    return id;
  },
  /** An evaluation case inside the dataset fixture. */
  caseId: async ({ t, wsA }) => {
    const botId = await insertBot(t, wsA);
    const datasets = await t.ds.query<{ id: string }[]>(
      `INSERT INTO eval_datasets (workspace_id, bot_id, name) VALUES ($1, $2, 'Isolation case eval') RETURNING id`,
      [wsA, botId],
    );
    const rows = await t.ds.query<{ id: string }[]>(
      `INSERT INTO eval_cases (workspace_id, dataset_id, question, expected_answer)
       VALUES ($1, $2, 'Isolation question', 'Isolation answer') RETURNING id`,
      [wsA, datasets[0]?.id],
    );
    const id = rows[0]?.id;
    if (id === undefined) throw new Error('caseId fixture: insert returned no id');
    return id;
  },
  /** A completed evaluation run and pending action run sharing the same foreign resource id. */
  runId: async ({ t, wsA, userA, ids }) => {
    const botId = ids['botId'];
    const actionId = ids['actionId'];
    const procedureId = ids['procedureId'];
    if (botId === undefined || actionId === undefined || procedureId === undefined) {
      throw new Error('runId fixture: botId, actionId, and procedureId fixtures must run first');
    }
    const datasets = await t.ds.query<{ id: string }[]>(
      `INSERT INTO eval_datasets (workspace_id, bot_id, name) VALUES ($1, $2, 'Isolation run eval') RETURNING id`,
      [wsA, botId],
    );
    const contacts = await t.ds.query<{ id: string }[]>(
      'INSERT INTO contacts (workspace_id) VALUES ($1) RETURNING id',
      [wsA],
    );
    const datasetId = datasets[0]?.id;
    const contactId = contacts[0]?.id;
    if (datasetId === undefined || contactId === undefined) {
      throw new Error('runId fixture: dataset or contact insert failed');
    }
    const conversations = await t.ds.query<{ id: string }[]>(
      `INSERT INTO conversations (workspace_id, bot_id, contact_id, status)
       VALUES ($1, $2, $3, 'needs_human') RETURNING id`,
      [wsA, botId, contactId],
    );
    const conversationId = conversations[0]?.id;
    if (conversationId === undefined) throw new Error('runId fixture: conversation insert failed');
    const id = newId();
    const rows = await t.ds.query<{ id: string }[]>(
      `INSERT INTO eval_runs (id, workspace_id, bot_id, dataset_id, status, config, cases_snapshot,
          cases_total, cases_done, summary, created_by, finished_at)
       VALUES ($1, $2, $3, $4, 'completed', '{}'::jsonb, '[]'::jsonb, 0, 0, '{}'::jsonb, $5, now())
       RETURNING id`,
      [id, wsA, botId, datasetId, userA.id],
    );
    if (rows[0]?.id !== id) throw new Error('runId fixture: eval run insert failed');
    await t.ds.query(
      `INSERT INTO bot_action_runs
         (id, workspace_id, bot_id, action_id, action_version, contact_id, idempotency_key,
          request_hash, payload_ciphertext, payload_iv, payload_tag, payload_key_version,
          status, confirmation_expires_at)
       VALUES ($1, $2, $3, $4, 1, $5, $6, 'isolation-hash', $7, $8, $9, 1,
               'pending_confirmation', now() + interval '15 minutes')`,
      [
        id,
        wsA,
        botId,
        actionId,
        contactId,
        `isolation-workspace-${id}`,
        Buffer.from('sealed-test-payload'),
        Buffer.alloc(12),
        Buffer.alloc(16),
      ],
    );
    await t.ds.query(
      `INSERT INTO bot_procedure_runs
         (id, workspace_id, bot_id, procedure_id, procedure_version, conversation_id, contact_id,
          variables_ciphertext, variables_iv, variables_tag, variables_key_version, status, deadline)
       VALUES ($1, $2, $3, $4, 1, $5, $6, $7, $8, $9, 1, 'paused', now() + interval '1 day')`,
      [
        id,
        wsA,
        botId,
        procedureId,
        conversationId,
        contactId,
        Buffer.from('sealed-test-variables'),
        Buffer.alloc(12),
        Buffer.alloc(16),
      ],
    );
    return id;
  },
  /** A knowledge source of a bot in workspace A. */
  sourceId: async ({ t, wsA }) => {
    const botId = await insertBot(t, wsA);
    const rows = await t.ds.query<{ id: string }[]>(
      `INSERT INTO knowledge_sources (workspace_id, bot_id, type, title)
       VALUES ($1, $2, 'text', 'Isolation source') RETURNING id`,
      [wsA, botId],
    );
    const id = rows[0]?.id;
    if (id === undefined) throw new Error('sourceId fixture: insert returned no id');
    return id;
  },
  /** A document (with a version) of a source of workspace A. */
  documentId: async ({ t, wsA }) => {
    const botId = await insertBot(t, wsA);
    const sources = await t.ds.query<{ id: string }[]>(
      `INSERT INTO knowledge_sources (workspace_id, bot_id, type, title)
       VALUES ($1, $2, 'text', 'Isolation source') RETURNING id`,
      [wsA, botId],
    );
    const sourceId = sources[0]?.id;
    if (sourceId === undefined) throw new Error('documentId fixture: source insert failed');
    const documents = await t.ds.query<{ id: string }[]>(
      `INSERT INTO documents (workspace_id, bot_id, source_id, title)
       VALUES ($1, $2, $3, 'Isolation document') RETURNING id`,
      [wsA, botId, sourceId],
    );
    const id = documents[0]?.id;
    if (id === undefined) throw new Error('documentId fixture: insert returned no id');
    return id;
  },
  /** A conversation (with its contact and bot) of workspace A. */
  conversationId: async ({ t, wsA }) => {
    const botId = await insertBot(t, wsA);
    const contacts = await t.ds.query<{ id: string }[]>(
      `INSERT INTO contacts (workspace_id, email, name)
       VALUES ($1, 'isolation-contact@example.com', 'Isolation contact') RETURNING id`,
      [wsA],
    );
    const contactId = contacts[0]?.id;
    if (contactId === undefined) throw new Error('conversationId fixture: contact insert failed');
    const rows = await t.ds.query<{ id: string }[]>(
      `INSERT INTO conversations (workspace_id, bot_id, contact_id, status, last_message_at)
       VALUES ($1, $2, $3, 'needs_human', now()) RETURNING id`,
      [wsA, botId, contactId],
    );
    const id = rows[0]?.id;
    if (id === undefined) throw new Error('conversationId fixture: insert returned no id');
    return id;
  },
  /** A customer upload attached to the workspace A conversation fixture. */
  uploadId: async ({ t, wsA, ids }) => {
    const conversationId = ids['conversationId'];
    if (conversationId === undefined) {
      throw new Error('uploadId fixture: conversationId fixture must run first');
    }
    const conversations = await t.ds.query<{ bot_id: string; contact_id: string }[]>(
      'SELECT bot_id, contact_id FROM conversations WHERE workspace_id = $1 AND id = $2',
      [wsA, conversationId],
    );
    const conversation = conversations[0];
    if (conversation === undefined) throw new Error('uploadId fixture: conversation was not found');
    const files = await t.ds.query<{ id: string }[]>(
      `INSERT INTO files (workspace_id, storage_key, filename, mime_type, size_bytes, sha256)
       VALUES ($1, $2, 'isolation.txt', 'text/plain', 1, $3) RETURNING id`,
      [wsA, `${wsA}/isolation-upload-${newId()}`, 'a'.repeat(64)],
    );
    const id = files[0]?.id;
    if (id === undefined) throw new Error('uploadId fixture: file insert failed');
    await t.ds.query(
      `INSERT INTO customer_uploads
         (file_id, workspace_id, bot_id, contact_id, conversation_id,
          sensitive_consent, scanned_at, expires_at)
       VALUES ($1, $2, $3, $4, $5, true, now(), now() + interval '1 day')`,
      [id, wsA, conversation.bot_id, conversation.contact_id, conversationId],
    );
    return id;
  },
  /** An internal note on a conversation in workspace A. */
  noteId: async ({ t, wsA, userA }) => {
    const botId = await insertBot(t, wsA);
    const contacts = await t.ds.query<{ id: string }[]>(
      `INSERT INTO contacts (workspace_id) VALUES ($1) RETURNING id`,
      [wsA],
    );
    const conversationRows = await t.ds.query<{ id: string }[]>(
      `INSERT INTO conversations (workspace_id, bot_id, contact_id, status)
       VALUES ($1, $2, $3, 'needs_human') RETURNING id`,
      [wsA, botId, contacts[0]?.id],
    );
    const conversationId = conversationRows[0]?.id;
    if (conversationId === undefined) throw new Error('noteId fixture: conversation insert failed');
    const rows = await t.ds.query<{ id: string }[]>(
      `INSERT INTO conversation_internal_notes
         (workspace_id, conversation_id, author_user_id, body)
       VALUES ($1, $2, $3, 'Isolation internal note') RETURNING id`,
      [wsA, conversationId, userA.id],
    );
    const id = rows[0]?.id;
    if (id === undefined) throw new Error('noteId fixture: insert returned no id');
    return id;
  },
  /** An AI message (with conversation, bot and contact) of workspace A. */
  messageId: async ({ t, wsA }) => {
    const botId = await insertBot(t, wsA);
    const contacts = await t.ds.query<{ id: string }[]>(
      `INSERT INTO contacts (workspace_id) VALUES ($1) RETURNING id`,
      [wsA],
    );
    const conversations = await t.ds.query<{ id: string }[]>(
      `INSERT INTO conversations (workspace_id, bot_id, contact_id)
       VALUES ($1, $2, $3) RETURNING id`,
      [wsA, botId, contacts[0]?.id],
    );
    const rows = await t.ds.query<{ id: string }[]>(
      `INSERT INTO messages (workspace_id, conversation_id, role, content)
       VALUES ($1, $2, 'ai', 'Isolation answer') RETURNING id`,
      [wsA, conversations[0]?.id],
    );
    const id = rows[0]?.id;
    if (id === undefined) throw new Error('messageId fixture: insert returned no id');
    return id;
  },
  /** A pending correction suggestion in workspace A. */
  suggestionId: async ({ t, wsA, userA }) => {
    const botId = await insertBot(t, wsA);
    const contact = await t.ds.query<{ id: string }[]>(
      `INSERT INTO contacts (workspace_id, name) VALUES ($1, 'Suggestion visitor') RETURNING id`,
      [wsA],
    );
    const conversation = await t.ds.query<{ id: string }[]>(
      `INSERT INTO conversations (workspace_id, bot_id, contact_id)
       VALUES ($1, $2, $3) RETURNING id`,
      [wsA, botId, contact[0]?.id],
    );
    const message = await t.ds.query<{ id: string }[]>(
      `INSERT INTO messages (workspace_id, conversation_id, role, content)
       VALUES ($1, $2, 'ai', 'Wrong answer') RETURNING id`,
      [wsA, conversation[0]?.id],
    );
    const rows = await t.ds.query<{ id: string }[]>(
      `INSERT INTO knowledge_suggestions
         (workspace_id, bot_id, message_id, conversation_id, question, answer, created_by)
       VALUES ($1, $2, $3, $4, 'Question', 'Correction', $5) RETURNING id`,
      [wsA, botId, message[0]?.id, conversation[0]?.id, userA.id],
    );
    const id = rows[0]?.id;
    if (id === undefined) throw new Error('suggestionId fixture: insert returned no id');
    return id;
  },
  /** A generation trace of workspace A. */
  traceId: async ({ t, wsA }) => {
    const botId = await insertBot(t, wsA);
    const rows = await t.ds.query<{ id: string }[]>(
      `INSERT INTO generation_traces
         (workspace_id, bot_id, origin, decision, retrieval)
       VALUES ($1, $2, 'widget', 'answered', '[]'::jsonb) RETURNING id`,
      [wsA, botId],
    );
    const id = rows[0]?.id;
    if (id === undefined) throw new Error('traceId fixture: insert returned no id');
    return id;
  },
  /** A pending invitation of workspace A. */
  invitationId: async ({ t, wsA, userA }) => {
    const rows = await t.ds.query<{ id: string }[]>(
      `INSERT INTO invitations (workspace_id, email, role, token_hash, invited_by, expires_at)
       VALUES ($1, $2, 'agent', $3, $4, now() + interval '7 days') RETURNING id`,
      [wsA, `invitee-${wsA}@example.com`, sha256Hex(`isolation-${wsA}`), userA.id],
    );
    const id = rows[0]?.id;
    if (id === undefined) throw new Error('invitationId fixture: insert returned no id');
    return id;
  },
  /** An API key belonging to workspace A. */
  keyId: async ({ t, wsA, userA }) => {
    const rows = await t.ds.query<{ id: string }[]>(
      `INSERT INTO api_keys
         (workspace_id, name, key_hash, key_prefix, scopes, created_by_user_id)
       VALUES ($1, 'Isolation key', $2, 'ak_live_isolation', $3, $4)
       RETURNING id`,
      [wsA, sha256Hex(`isolation-key-${wsA}`), ['conversations:read'], userA.id],
    );
    const id = rows[0]?.id;
    if (id === undefined) throw new Error('keyId fixture: insert returned no id');
    return id;
  },
  /** An integration connection belonging to workspace A. */
  integrationId: async ({ t, wsA }) => {
    const rows = await t.ds.query<{ id: string }[]>(
      `INSERT INTO integrations
         (workspace_id, provider, name, status, scopes, external_account_id,
          transcript_sharing, last_error, disconnected_at)
       VALUES ($1, 'hubspot', 'Isolation CRM', 'active', $2, NULL, false, NULL, NULL)
       RETURNING id`,
      [wsA, ['contacts.read']],
    );
    const id = rows[0]?.id;
    if (id === undefined) throw new Error('integrationId fixture: insert returned no id');
    return id;
  },
  /** A webhook belonging to workspace A. */
  webhookId: async ({ t, wsA }) => {
    const rows = await t.ds.query<{ id: string }[]>(
      `INSERT INTO webhooks
         (workspace_id, url, events, status, secret_ciphertext, secret_iv, secret_tag, key_version)
       VALUES ($1, 'https://hooks.example.test/isolation', $2, 'active', $3, $4, $5, 1)
       RETURNING id`,
      [
        wsA,
        ['message.created'],
        Buffer.from('isolation-secret'),
        Buffer.alloc(12),
        Buffer.alloc(16),
      ],
    );
    const id = rows[0]?.id;
    if (id === undefined) throw new Error('webhookId fixture: insert returned no id');
    return id;
  },
  /** A webhook delivery belonging to workspace A. */
  deliveryId: async ({ t, wsA }) => {
    const webhookRows = await t.ds.query<{ id: string }[]>(
      `INSERT INTO webhooks
         (workspace_id, url, events, status, secret_ciphertext, secret_iv, secret_tag, key_version)
       VALUES ($1, 'https://hooks.example.test/isolation-delivery', $2, 'active', $3, $4, $5, 1)
       RETURNING id`,
      [
        wsA,
        ['message.created'],
        Buffer.from('isolation-secret'),
        Buffer.alloc(12),
        Buffer.alloc(16),
      ],
    );
    const webhookId = webhookRows[0]?.id;
    if (webhookId === undefined) throw new Error('deliveryId fixture: webhook insert failed');
    const rows = await t.ds.query<{ id: string }[]>(
      `INSERT INTO webhook_deliveries
         (workspace_id, webhook_id, event_id, event_type, status, attempt_count)
       VALUES ($1, $2, $3, 'message.created', 'failed', 1)
       RETURNING id`,
      [wsA, webhookId, newId()],
    );
    const id = rows[0]?.id;
    if (id === undefined) throw new Error('deliveryId fixture: insert returned no id');
    return id;
  },
  /** A saved reply owned by workspace A. */
  replyId: async ({ t, wsA, userA }) => {
    const rows = await t.ds.query<{ id: string }[]>(
      `INSERT INTO saved_replies
         (workspace_id, title, body, normalized_title, created_by, updated_by)
       VALUES ($1, 'Isolation reply', 'Isolation body', 'isolation reply', $2, $2)
       RETURNING id`,
      [wsA, userA.id],
    );
    const id = rows[0]?.id;
    if (id === undefined) throw new Error('replyId fixture: insert returned no id');
    return id;
  },
};

/** Valid non-resource path parameters used to exercise route guards without modeling them as tenant data. */
export const ISOLATION_STATIC_PARAMS: Record<string, string> = {
  provider: 'hubspot',
  notificationId: '00000000-0000-4000-8000-000000000099',
  fromId: '00000000-0000-4000-8000-000000000098',
  toId: '00000000-0000-4000-8000-000000000097',
};

/** Workspace-scoped routes that need no isolation check, each with the reason. */
export const ISOLATION_EXEMPT: { method: string; path: string; reason: string }[] = [];

/**
 * Valid request bodies, keyed by `METHOD /path`, so a request with B's own workspace id reaches
 * the service (instead of failing validation) and the service's tenant check is what answers.
 * `ids` holds the fixture ids of workspace A, including `memberUserId` for body references.
 */
export const ISOLATION_BODIES: Record<string, (ids: Record<string, string>) => unknown> = {
  'PATCH /api/v1/workspaces/:workspaceId': () => ({ name: 'Renamed by B' }),
  'PATCH /api/v1/workspaces/:workspaceId/members/:userId': () => ({ role: 'admin' }),
  'POST /api/v1/workspaces/:workspaceId/invitations': () => ({
    email: 'isolation@example.com',
    role: 'agent',
  }),
  'POST /api/v1/workspaces/:workspaceId/transfer-ownership': (ids) => ({
    userId: ids['userId'],
  }),
  'POST /api/v1/workspaces/:workspaceId/conversations/:conversationId/messages': () => ({
    content: 'Isolation reply',
  }),
  'POST /api/v1/workspaces/:workspaceId/conversations/:conversationId/typing': () => ({
    active: true,
  }),
  'PATCH /api/v1/workspaces/:workspaceId/conversations/:conversationId/visitor-blocks': () => ({
    target: 'visitor',
    blocked: true,
  }),
  'POST /api/v1/workspaces/:workspaceId/conversations/:conversationId/messages/:messageId/review':
    () => ({ verdict: 'incorrect', question: 'Question', answer: 'Correction' }),
  'POST /api/v1/workspaces/:workspaceId/knowledge/suggestions/:suggestionId/approve': () => ({}),
  'POST /api/v1/workspaces/:workspaceId/knowledge/suggestions/:suggestionId/reject': () => ({}),
  'PATCH /api/v1/workspaces/:workspaceId/conversations/:conversationId/assignment': (ids) => ({
    assignedUserId: ids['userId'],
    expectedWorkflowVersion: 1,
    mutationId: newId(),
  }),
  'PATCH /api/v1/workspaces/:workspaceId/conversations/:conversationId/priority': () => ({
    priority: 'high',
    expectedWorkflowVersion: 1,
    mutationId: newId(),
  }),
  'PATCH /api/v1/workspaces/:workspaceId/conversations/:conversationId/tags': () => ({
    tags: ['billing'],
  }),
  'PATCH /api/v1/workspaces/:workspaceId/private-egress/connections/:connectionId': () => ({
    enabled: false,
  }),
  'POST /api/v1/workspaces/:workspaceId/saved-replies': () => ({
    title: 'Isolation reply',
    body: 'Isolation body',
  }),
  'PATCH /api/v1/workspaces/:workspaceId/saved-replies/:replyId': () => ({
    title: 'Changed reply',
    body: 'Changed body',
  }),
  'PATCH /api/v1/workspaces/:workspaceId/saved-replies/order': (ids) => ({
    ids: [ids['replyId']],
  }),
  'POST /api/v1/workspaces/:workspaceId/conversations/:conversationId/agent-assist/suggested-reply':
    () => ({ idempotencyKey: newId() }),
  'POST /api/v1/workspaces/:workspaceId/conversations/:conversationId/internal-notes': () => ({
    body: 'Isolation note from workspace B',
  }),
  'PATCH /api/v1/workspaces/:workspaceId/conversations/:conversationId/internal-notes/:noteId':
    () => ({ body: 'Changed note', expectedVersion: 1 }),
  'DELETE /api/v1/workspaces/:workspaceId/conversations/:conversationId/internal-notes/:noteId':
    () => ({ expectedVersion: 1 }),
  'POST /api/v1/workspaces/:workspaceId/credentials': () => ({
    provider: 'mock',
    label: 'Isolation',
  }),
  'PATCH /api/v1/workspaces/:workspaceId/credentials/:credentialId': () => ({
    label: 'Renamed by B',
  }),
  'POST /api/v1/workspaces/:workspaceId/credentials/:credentialId/test': () => ({}),
  'POST /api/v1/workspaces/:workspaceId/integrations/:integrationId/zendesk/case-status': () => ({
    caseId: '12345',
    status: 'open',
    updatedAt: '2026-12-04T00:00:00.000Z',
  }),
  'PUT /api/v1/workspaces/:workspaceId/model-prices': () => ({ prices: [] }),
  'POST /api/v1/workspaces/:workspaceId/bots/:botId/prompt-versions': () => ({
    systemPrompt: 'Isolation prompt',
    activate: false,
  }),
  'POST /api/v1/workspaces/:workspaceId/bots/:botId/tools': () => ({
    name: 'lookup_status',
    description: 'Look up a public status.',
    useWhen: 'When a status is requested.',
    neverUse: 'For private customer data.',
    failureBehavior: 'Say the status is unavailable.',
    enabled: false,
    endpoint: 'https://status.example.test/lookup',
    authHeaderName: null,
    inputs: [],
    query: [],
    responseFields: [
      { path: 'status', name: 'status', description: 'Public status.', visibleToVisitor: true },
    ],
    timeoutMs: 5_000,
    maxCalls: 1,
    testArguments: {},
  }),
  'PATCH /api/v1/workspaces/:workspaceId/bots/:botId/tools/:toolId': () => ({
    description: 'Updated by workspace B.',
  }),
  'PATCH /api/v1/workspaces/:workspaceId/bots/:botId/actions/:actionId': () => ({
    description: 'Updated by workspace B.',
  }),
  'POST /api/v1/workspaces/:workspaceId/bots/:botId/actions/:actionId/test': () => ({
    arguments: { recordId: 'isolation-record' },
    identity: { externalId: 'isolation-customer' },
  }),
  'PATCH /api/v1/workspaces/:workspaceId/bots/:botId/procedures/:procedureId/draft': () => ({
    name: 'Isolation procedure',
    description: 'A procedure used to verify workspace isolation.',
    deadlineMinutes: 1_440,
    triggerPhrases: ['isolation procedure'],
    variables: [],
    knowledgeSourceIds: [],
    steps: [{ type: 'finish', message: 'Isolation procedure complete.' }],
  }),
  'POST /api/v1/workspaces/:workspaceId/bots/:botId/procedures/:procedureId/restore': () => ({
    version: 1,
  }),
  'POST /api/v1/workspaces/:workspaceId/bots/:botId/procedures/:procedureId/simulate': () => ({}),
  'PATCH /api/v1/workspaces/:workspaceId/bots/:botId/procedures/:procedureId/enabled': () => ({
    enabled: true,
  }),
  'PATCH /api/v1/workspaces/:workspaceId/bots/:botId/procedures/control': () => ({
    enabled: true,
  }),
  'POST /api/v1/workspaces/:workspaceId/procedure-runs/:runId/cancel': () => ({
    reason: 'Isolation test',
  }),
  'POST /api/v1/workspaces/:workspaceId/usage/task-quality/reviews/:runId': () => ({
    score: 'poor',
    reason: 'unsafe_or_unauthorized',
  }),
  'PATCH /api/v1/workspaces/:workspaceId/usage/improvements/groups/:groupId': () => ({
    label: 'Changed isolation group',
  }),
  'POST /api/v1/workspaces/:workspaceId/usage/improvements/groups/:groupId/members': (ids) => ({
    sourceType: 'message',
    sourceId: ids['messageId'],
    newGroupLabel: 'Isolation subgroup',
  }),
  'POST /api/v1/workspaces/:workspaceId/usage/improvements/groups/:groupId/review': () => ({
    note: 'Reviewed isolation fixture.',
  }),
  'POST /api/v1/workspaces/:workspaceId/usage/improvements/groups/:groupId/suggestions': () => ({
    kind: 'regression_case',
  }),
  'POST /api/v1/workspaces/:workspaceId/usage/improvements/suggestions/:suggestionId/review':
    () => ({
      decision: 'approve',
    }),
  'POST /api/v1/workspaces/:workspaceId/usage/improvements/suggestions/:suggestionId/link': (
    ids,
  ) => ({
    resourceType: 'eval_case',
    resourceId: ids['caseId'],
  }),
  'PATCH /api/v1/workspaces/:workspaceId/procedure-runs/:runId/approval': () => ({
    approved: false,
  }),
  'PATCH /api/v1/workspaces/:workspaceId/action-runs/:runId/approval': () => ({
    approved: false,
  }),
  'POST /api/v1/workspaces/:workspaceId/bots/:botId/prompt-versions/:versionId/activate':
    () => ({}),
  'POST /api/v1/workspaces/:workspaceId/bots/:botId/eval/datasets': () => ({
    name: 'Created by B',
  }),
  'PATCH /api/v1/workspaces/:workspaceId/bots/:botId/eval/datasets/:datasetId': () => ({
    name: 'Changed by B',
  }),
  'POST /api/v1/workspaces/:workspaceId/bots/:botId/eval/datasets/:datasetId/cases': () => ({
    question: 'Isolation question',
    expectedAnswer: 'Isolation answer',
  }),
  'PATCH /api/v1/workspaces/:workspaceId/bots/:botId/eval/cases/:caseId': () => ({
    question: 'Changed question',
  }),
  'POST /api/v1/workspaces/:workspaceId/bots/:botId/eval/datasets/:datasetId/import': () => ({
    format: 'ailoom-eval-dataset',
    version: 1,
    cases: [],
  }),
  'POST /api/v1/workspaces/:workspaceId/bots/:botId/eval/runs': (ids) => ({
    datasetId: ids['datasetId'],
    judgeCredentialId: ids['credentialId'],
    judgeModel: 'mock-chat',
  }),
  'PUT /api/v1/workspaces/:workspaceId/bots/:botId/eval/gate': (ids) => ({
    datasetId: ids['datasetId'],
    minPassRate: 0.8,
    maxRegression: 0.1,
  }),
  'POST /api/v1/workspaces/:workspaceId/bots': (ids) => ({
    name: 'Isolation bot',
    chatCredentialId: ids['credentialId'],
    chatModel: 'mock-chat',
  }),
  'PATCH /api/v1/workspaces/:workspaceId/bots/:botId': () => ({ name: 'Renamed by B' }),
  'PATCH /api/v1/workspaces/:workspaceId/bots/:botId/sources/:sourceId': () => ({
    recrawlInterval: '7 days',
  }),
  'PUT /api/v1/workspaces/:workspaceId/bots/:botId/documents/:documentId/content': () => ({
    content: 'Changed text',
  }),
};

/**
 * Routes whose body names a resource of workspace A. They are also called with B's own
 * workspace id, where only the service's tenant check can answer 404.
 */
export const BODY_REFERENCES = new Set([
  'POST /api/v1/workspaces/:workspaceId/transfer-ownership',
  'POST /api/v1/workspaces/:workspaceId/bots',
  'POST /api/v1/workspaces/:workspaceId/knowledge/suggestions/:suggestionId/approve',
  'POST /api/v1/workspaces/:workspaceId/knowledge/suggestions/:suggestionId/reject',
  'PATCH /api/v1/workspaces/:workspaceId/conversations/:conversationId/assignment',
  'PATCH /api/v1/workspaces/:workspaceId/saved-replies/order',
  'POST /api/v1/workspaces/:workspaceId/usage/improvements/groups/:groupId/members',
  'POST /api/v1/workspaces/:workspaceId/usage/improvements/suggestions/:suggestionId/link',
]);

/** Routes whose query names a workspace-owned resource of workspace A. */
export const QUERY_REFERENCES = new Set([
  'GET /api/v1/workspaces/:workspaceId/usage/outcomes',
  'GET /api/v1/workspaces/:workspaceId/usage/task-quality',
  'GET /api/v1/workspaces/:workspaceId/usage/task-quality/reviews',
  'GET /api/v1/workspaces/:workspaceId/usage/improvements/groups',
  'GET /api/v1/workspaces/:workspaceId/bots/:botId/procedures/:procedureId/diff',
]);
