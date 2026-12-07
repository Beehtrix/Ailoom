// SPDX-License-Identifier: AGPL-3.0-only
import { HANDOFF_REASONS, type HandoffReason } from '@app/shared';

const HANDOFF_REASON_LABELS: Record<HandoffReason, string> = {
  visitor_request: 'Visitor requested a person',
  handoff_intent: 'The conversation needs a person',
  no_answer: 'The assistant could not answer',
  negative_feedback: 'The visitor was not satisfied',
  agent_takeover: 'An agent took over',
  task_timeout: 'A task timed out',
  task_failure: 'A task failed',
};

export function slackWebhookDisplayUrl(rawUrl: string): string {
  const url = new URL(rawUrl);
  return `${url.origin}/services/[hidden]`;
}

export function slackHandoffText(
  data: unknown,
  conversationId: string,
  workspaceId: string,
  publicUrl: URL,
): string {
  const payload = typeof data === 'object' && data !== null ? data : {};
  const record = payload as Record<string, unknown>;
  const allowedReason = HANDOFF_REASONS.find((reason) => reason === record['reason']);
  const reasonLabel =
    allowedReason === undefined ? 'Reason not specified' : HANDOFF_REASON_LABELS[allowedReason];
  const conversationUrl = new URL(
    `/w/${encodeURIComponent(workspaceId)}/conversations/${encodeURIComponent(conversationId)}`,
    publicUrl,
  );

  return [
    'New AiLoom handoff requested',
    `Reason: ${reasonLabel}`,
    `Open conversation: ${conversationUrl.toString()}`,
  ].join('\n');
}
