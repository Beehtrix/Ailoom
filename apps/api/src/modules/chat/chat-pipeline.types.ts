// SPDX-License-Identifier: AGPL-3.0-only
import type { BotToolDto, EvalToolFixture, ProviderKind, TraceOrigin } from '@app/shared';
import type { TraceToolCall } from '@app/shared';

import type { ModelMessage, ProviderToolDefinition } from '../../providers';
import type { BotEntity } from '../bots';
import type { ProcedureTurnResult } from '../procedures/procedure-runtime.service';
import type { RetrievalResult } from '../retrieval';
import type { AnswerSink } from './answer-sink';
import type { AnswerVerificationResult } from './answer-verifier.service';
import type { OrchestratorInput } from './chat-orchestrator.types';
import type { BeginTurnResult, FinalizeInput } from './chat-persistence.service';
import type { EscalationReason } from './domain/escalation';
import type { PromptHistoryMessage } from './domain/prompt-assembly';
import type { QueryRewriteResult } from './query-rewriter.service';

export interface ChatRunState {
  input: OrchestratorInput;
  sink: AnswerSink;
  startedAt: number;
  toolTurnId: string;
  signal: AbortSignal;
  origin: TraceOrigin;
  turn: BeginTurnResult | null;
  messageId: string;
}

export interface PreparedChatTurn extends ChatRunState {
  bot: BotEntity;
  history: PromptHistoryMessage[];
  operatorInstructions: string;
  promptVersionId: string | null;
  configuredTools: ConfiguredChatTool[];
  toolFixtures: EvalToolFixture[];
}

export interface ConfiguredChatTool {
  id: string;
  version: number;
  name: string;
  description: string;
  useWhen: string;
  neverUse: string;
  failureBehavior: string;
  inputs: BotToolDto['inputs'];
  responseFields: {
    name: string;
    path: string;
    description: string;
    visibleToVisitor?: boolean;
  }[];
  maxCalls: number;
}

export type PrecheckOutcome =
  | { kind: 'stop' }
  | { kind: 'continue'; prepared: PreparedChatTurn }
  | { kind: 'escalate'; prepared: PreparedChatTurn; reason: EscalationReason }
  | { kind: 'procedure'; prepared: PreparedChatTurn; result: ProcedureTurnResult };

export interface RetrievedChatTurn {
  prepared: PreparedChatTurn;
  chatCredentialId: string;
  chatModel: string;
  chatProvider: ProviderKind;
  modelRoutingReason: 'primary' | 'simple_question';
  queryRewrite: QueryRewriteResult;
  retrieved: RetrievalResult;
  decision: ReturnType<typeof import('./domain/escalation').decideRetrieval>;
  used: RetrievalResult['chunks'];
  usedIds: Set<string>;
  messages: ModelMessage[];
}

export type RetrievalOutcome =
  | { kind: 'ready'; value: RetrievedChatTurn }
  | { kind: 'aborted'; queryRewrite: QueryRewriteResult | null }
  | {
      kind: 'failed';
      bot: BotEntity;
      chatProvider: ProviderKind;
      chatModel: string;
      modelRoutingReason: 'primary' | 'simple_question';
      queryRewrite: QueryRewriteResult;
      error: unknown;
    };

export interface ToolLoopState {
  toolRequest:
    | Record<string, never>
    | { tools: Record<string, ProviderToolDefinition>; maxToolCalls: number; maxSteps: number };
  toolExecution: { started: boolean; progressSent: boolean };
  toolTraceCalls: TraceToolCall[];
  verificationToolEvidence: string[];
}

export interface ChatUsage {
  provider: ProviderKind;
  model: string;
  inputTokens: number;
  outputTokens: number;
}

export type GenerationOutcome =
  | {
      kind: 'complete';
      content: string;
      liveCheckContent: string;
      citations: FinalizeInput['citations'];
      requestSnapshot: unknown;
      chat: ChatUsage;
      failedChatCalls: NonNullable<FinalizeInput['additionalChatCalls']>;
      answerVerification: AnswerVerificationResult | null;
      decisionReason: string | null;
      ttftMs: number | null;
    }
  | {
      kind: 'unsupported';
      chat: ChatUsage;
      failedChatCalls: NonNullable<FinalizeInput['additionalChatCalls']>;
      answerVerification: AnswerVerificationResult;
      ttftMs: number | null;
    }
  | {
      kind: 'aborted';
      partial: string;
      chat: ChatUsage;
      failedChatCalls: NonNullable<FinalizeInput['additionalChatCalls']>;
    }
  | {
      kind: 'failed';
      error: unknown;
      chat: ChatUsage;
      failedChatCalls: NonNullable<FinalizeInput['additionalChatCalls']>;
      answerVerification: AnswerVerificationResult | null;
      ttftMs: number | null;
      fallbackFailure: { failed: boolean; snapshot: unknown };
    };
