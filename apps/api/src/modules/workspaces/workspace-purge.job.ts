// SPDX-License-Identifier: AGPL-3.0-only
import { z } from 'zod';

import { defineJob } from '../../jobs';

/** Hard-deletes a soft-deleted workspace (spec §9.1 `workspaces.deleted_at`). */
export const WORKSPACE_PURGE_JOB = defineJob({
  name: 'workspace.purge',
  schema: z.object({ workspaceId: z.uuid() }),
  retryLimit: 3,
  retryBackoff: true,
  concurrency: 1,
});

/**
 * Every table with a `workspace_id`, children before parents, so no foreign key with
 * `NO ACTION` (e.g. `bots → provider_credentials`) blocks a delete. A test asserts this equals
 * the set of tables that have the column, so a new tenant table cannot be forgotten.
 */
export const PURGE_ORDER: readonly string[] = [
  'notifications',
  'conversation_ai_artifacts',
  'conversation_internal_notes',
  'tool_invocations',
  'generation_traces',
  'usage_daily',
  'support_improvement_suggestions',
  'support_improvement_group_reviews',
  'support_improvement_group_assignments',
  'support_improvement_groups',
  'bot_procedure_reviews',
  'bot_procedure_external_events',
  'bot_procedure_run_events',
  'bot_procedure_runs',
  'bot_procedure_controls',
  'bot_procedure_simulation_runs',
  'bot_procedure_versions',
  'bot_procedures',
  'messages',
  'conversations',
  'visitor_identity_codes',
  'bot_action_receipts',
  'bot_action_runs',
  'bot_procedure_followup_preferences',
  'contacts',
  'contact_external_links',
  'saved_replies',
  'integration_deliveries',
  'integration_events',
  'integration_oauth_states',
  'webhook_deliveries',
  'webhooks',
  'chunks',
  'document_versions',
  'documents',
  'knowledge_sources',
  'knowledge_suggestions',
  'prompt_versions',
  'eval_results',
  'eval_cases',
  'eval_runs',
  'eval_datasets',
  'bot_tool_auth_secrets',
  'bot_action_auth_secrets',
  'bot_action_versions',
  'bot_actions',
  'workspace_action_controls',
  'bot_tool_versions',
  'bot_tools',
  'visitor_identity_assertions',
  'bots',
  'provider_credentials',
  'integration_credentials',
  'integrations',
  'model_prices',
  'files',
  'invitations',
  'api_keys',
  'memberships',
  'audit_log',
];
