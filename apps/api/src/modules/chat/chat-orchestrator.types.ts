// SPDX-License-Identifier: AGPL-3.0-only
import type { EvalToolDefinition, EvalToolFixture } from '@app/shared';

import type { ToolVisitorIdentity } from '../tools';

/** Spec §13.5: longer messages are rejected before anything is stored. */
export const VISITOR_MESSAGE_MAX = 2_000;

export interface OrchestratorInput {
  workspaceId: import('../../db/ids').WorkspaceId;
  botId: string;
  mode:
    | {
        kind: 'widget';
        conversationId: string;
        contactId: string;
        content: string;
        identity?: ToolVisitorIdentity | null;
      }
    | {
        kind: 'playground';
        history: { role: 'visitor' | 'ai'; content: string }[];
        content: string;
      }
    | {
        kind: 'eval';
        runId: string;
        caseId: string;
        history: { role: 'visitor' | 'ai'; content: string }[];
        content: string;
        overrides: {
          promptVersionId?: string | null;
          chatCredentialId?: string;
          chatModel?: string;
          economyChatCredentialId?: string | null;
          economyChatModel?: string | null;
          hasEnabledTools?: boolean;
          retrievalThreshold?: number;
          retrievalMode?: 'vector' | 'hybrid';
          rerankingEnabled?: boolean;
          queryRewritingEnabled?: boolean;
          answerVerificationEnabled?: boolean;
          toolDefinitions?: EvalToolDefinition[];
          toolFixtures?: EvalToolFixture[];
        };
      };
  signal: AbortSignal;
}
