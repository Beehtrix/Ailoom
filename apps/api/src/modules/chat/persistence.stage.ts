// SPDX-License-Identifier: AGPL-3.0-only
import type { ErrorCode, HandoffReason } from '@app/shared';

import { type Clock } from '../../common/clock';
import { AppError } from '../../common/errors';
import { redactPii } from '../../common/pii-redaction';
import { type BotsRepository } from '../bots';
import type { RetrievalResult } from '../retrieval';
import type { AnswerVerificationResult } from './answer-verifier.service';
import { type ChatPersistence, type FinalizeInput } from './chat-persistence.service';
import type {
  ChatRunState,
  GenerationOutcome,
  PreparedChatTurn,
  RetrievedChatTurn,
  ToolLoopState,
} from './chat-pipeline.types';
import type { EscalationReason } from './domain/escalation';
import { escalationOutcome } from './domain/escalation';
import { PLATFORM_PROMPT_VERSION } from './domain/platform-prompt';
import { embeddingTrace, retrievalTrace } from './persistence.helpers';
import type { QueryRewriteResult } from './query-rewriter.service';

/** Writes terminal turn state and reports success, escalation, abort and failure to the sink. */
export class PersistenceStage {
  constructor(
    private readonly persistence: ChatPersistence,
    private readonly bots: BotsRepository,
    private readonly clock: Clock,
  ) {}

  async completeProcedure(
    prepared: PreparedChatTurn,
    procedure: import('../procedures/procedure-runtime.service').ProcedureTurnResult,
  ): Promise<void> {
    const { input, bot, turn, sink } = prepared;
    const content = redactPii(procedure.message, bot.piiRedactionCategories);
    sink.delta(content);
    await this.persistence.finalize({
      workspaceId: input.workspaceId,
      botId: input.botId,
      conversationId: turn?.conversation.id ?? null,
      aiMessageId: turn?.aiMessageId ?? null,
      triggerMessageId: turn?.visitorMessage.id ?? null,
      origin: 'widget',
      content,
      status: 'complete',
      citations: [],
      decision: procedure.handoff ? 'escalated' : 'answered',
      decisionReason: `procedure_${procedure.status}`,
      retrieval: [],
      retrievalMode: bot.retrievalMode,
      topScore: null,
      promptVersionId: null,
      platformPromptVersion: PLATFORM_PROMPT_VERSION,
      chat: null,
      embedding: null,
      requestSnapshot: {
        procedure: {
          runId: procedure.runId,
          procedureId: procedure.procedureId,
          version: procedure.procedureVersion,
          status: procedure.status,
        },
      },
      toolCalls: procedure.toolCalls,
      ...(procedure.toolTurnId === null ? {} : { toolTurnId: procedure.toolTurnId }),
      latencyMs: this.elapsed(prepared.startedAt),
      ttftMs: this.elapsed(prepared.startedAt),
      error: null,
      escalation: procedure.handoff ? { setsNeedsHuman: true, reason: 'visitor_request' } : null,
    });
    if (procedure.handoff) {
      sink.escalated({
        messageId: prepared.messageId,
        reason: 'visitor_request',
        behavior: 'auto_handoff',
        content,
      });
    } else {
      sink.completed({ messageId: prepared.messageId, content, citations: [] });
    }
  }

  async completeAnswer(
    retrievedTurn: RetrievedChatTurn,
    toolLoop: ToolLoopState,
    answer: Extract<GenerationOutcome, { kind: 'complete' }>,
  ): Promise<void> {
    const { prepared } = retrievedTurn;
    const { input, bot, turn, sink } = prepared;
    // Spec §14.1/review focus 5: the bot may have been deleted while it was answering.
    if (!(await this.bots.existsLive(input.workspaceId, input.botId))) {
      await this.botUnavailable(prepared, answer.liveCheckContent);
      return;
    }

    const result = await this.persistence.finalize({
      workspaceId: input.workspaceId,
      botId: input.botId,
      conversationId: turn?.conversation.id ?? null,
      aiMessageId: turn?.aiMessageId ?? null,
      triggerMessageId: turn?.visitorMessage.id ?? null,
      origin: prepared.origin,
      content: answer.content,
      status: 'complete',
      citations: answer.citations,
      decision: 'answered',
      decisionReason: answer.decisionReason,
      modelRoutingReason: retrievedTurn.modelRoutingReason,
      retrieval: retrievalTrace(retrievedTurn.retrieved, retrievedTurn.usedIds),
      retrievalMode: retrievedTurn.retrieved.retrievalMode,
      retrievalMs: retrievedTurn.retrieved.retrievalMs,
      rerankingApplied: retrievedTurn.retrieved.rerankingApplied,
      rerankingMs: retrievedTurn.retrieved.rerankingMs,
      rerankingFailure: retrievedTurn.retrieved.rerankingFailure,
      queryRewritingApplied: retrievedTurn.queryRewrite.applied,
      queryRewritingMs: retrievedTurn.queryRewrite.durationMs,
      queryRewritingFailure: retrievedTurn.queryRewrite.failure,
      answerVerificationStatus: answer.answerVerification?.status ?? null,
      answerVerificationMs: answer.answerVerification?.durationMs ?? 0,
      retrievalCostUsd: retrievedTurn.retrieved.retrievalCostUsd,
      topScore: retrievedTurn.retrieved.topScore,
      promptVersionId: prepared.promptVersionId,
      platformPromptVersion: PLATFORM_PROMPT_VERSION,
      chat: answer.chat,
      additionalChatCalls: [
        ...answer.failedChatCalls,
        ...(retrievedTurn.queryRewrite.usage === null ? [] : [retrievedTurn.queryRewrite.usage]),
        ...(answer.answerVerification?.usage === null ||
        answer.answerVerification?.usage === undefined
          ? []
          : [answer.answerVerification.usage]),
      ],
      embedding: embeddingTrace(retrievedTurn.retrieved, bot),
      // Tool results are represented only by their redacted invocation summary in the trace.
      requestSnapshot: toolLoop.toolExecution.started ? null : answer.requestSnapshot,
      toolCalls: toolLoop.toolTraceCalls,
      toolTurnId: prepared.toolTurnId,
      latencyMs: this.elapsed(prepared.startedAt),
      ttftMs: answer.ttftMs,
      error: null,
      escalation: null,
    });

    sink.completed({
      messageId: prepared.messageId,
      content: answer.content,
      citations: answer.citations,
    });
    if (prepared.origin === 'playground' || prepared.origin === 'eval') {
      sink.trace?.({
        traceId: result.traceId,
        decision: 'answered',
        topScore: retrievedTurn.retrieved.topScore,
        inputTokens:
          answer.chat.inputTokens +
          answer.failedChatCalls.reduce((sum, call) => sum + call.inputTokens, 0) +
          (retrievedTurn.queryRewrite.usage?.inputTokens ?? 0) +
          (answer.answerVerification?.usage?.inputTokens ?? 0),
        outputTokens:
          answer.chat.outputTokens +
          answer.failedChatCalls.reduce((sum, call) => sum + call.outputTokens, 0) +
          (retrievedTurn.queryRewrite.usage?.outputTokens ?? 0) +
          (answer.answerVerification?.usage?.outputTokens ?? 0),
        costUsd: result.costUsd,
        latencyMs: this.elapsed(prepared.startedAt),
      });
    }
  }

  async escalate(input: {
    prepared: PreparedChatTurn;
    retrieved: RetrievalResult | null;
    usedIds: Set<string>;
    reason: EscalationReason;
    chat: FinalizeInput['chat'];
    error: string | null;
    requestSnapshot: unknown;
    ttftMs: number | null;
    queryRewrite?: QueryRewriteResult | null;
    answerVerification?: AnswerVerificationResult | null;
    additionalChatCalls?: NonNullable<FinalizeInput['additionalChatCalls']>;
    decisionReason?: string;
    toolCalls?: ToolLoopState['toolTraceCalls'];
    toolTurnId?: string;
    modelRoutingReason?: 'primary' | 'simple_question';
  }): Promise<void> {
    const { prepared } = input;
    const outcome = escalationOutcome(prepared.bot, input.reason);
    let result: { traceId: string; costUsd: string };
    try {
      result = await this.persistence.finalize({
        workspaceId: prepared.input.workspaceId,
        botId: prepared.input.botId,
        conversationId: prepared.turn?.conversation.id ?? null,
        aiMessageId: prepared.turn?.aiMessageId ?? null,
        triggerMessageId: prepared.turn?.visitorMessage.id ?? null,
        origin: prepared.origin,
        content: outcome.content,
        status: 'complete',
        citations: [],
        decision: 'escalated',
        decisionReason: input.decisionReason ?? input.reason,
        retrieval: input.retrieved === null ? [] : retrievalTrace(input.retrieved, input.usedIds),
        retrievalMode: input.retrieved?.retrievalMode ?? prepared.bot.retrievalMode,
        retrievalMs: input.retrieved?.retrievalMs,
        rerankingApplied: input.retrieved?.rerankingApplied,
        rerankingMs: input.retrieved?.rerankingMs,
        rerankingFailure: input.retrieved?.rerankingFailure,
        queryRewritingApplied: input.queryRewrite?.applied ?? false,
        queryRewritingMs: input.queryRewrite?.durationMs ?? 0,
        queryRewritingFailure: input.queryRewrite?.failure ?? null,
        answerVerificationStatus: input.answerVerification?.status ?? null,
        answerVerificationMs: input.answerVerification?.durationMs ?? 0,
        retrievalCostUsd: input.retrieved?.retrievalCostUsd,
        topScore: input.retrieved?.topScore ?? null,
        promptVersionId: prepared.promptVersionId,
        platformPromptVersion: PLATFORM_PROMPT_VERSION,
        chat: input.chat,
        modelRoutingReason: input.modelRoutingReason,
        additionalChatCalls: [
          ...(input.additionalChatCalls ?? []),
          ...(input.queryRewrite?.usage === null || input.queryRewrite?.usage === undefined
            ? []
            : [input.queryRewrite.usage]),
        ],
        embedding: input.retrieved === null ? null : embeddingTrace(input.retrieved, prepared.bot),
        requestSnapshot: input.requestSnapshot,
        latencyMs: this.elapsed(prepared.startedAt),
        ttftMs: input.ttftMs,
        error: input.error,
        toolCalls: input.toolCalls ?? [],
        ...(input.toolTurnId === undefined ? {} : { toolTurnId: input.toolTurnId }),
        escalation: {
          setsNeedsHuman: outcome.setsNeedsHuman,
          reason: handoffReason(input.reason),
        },
      });
    } catch (error) {
      if (error instanceof AppError && error.code === 'not_found') {
        await this.botUnavailable(prepared, outcome.content);
        return;
      }
      this.reportError(prepared.sink, error);
      return;
    }

    if (input.reason === 'handoff_intent') {
      prepared.sink.handoffOffered({ messageId: prepared.messageId, reason: 'handoff_intent' });
    } else {
      prepared.sink.escalated({
        messageId: prepared.messageId,
        reason: input.reason,
        behavior: outcome.behavior,
        content: outcome.content,
      });
    }
    if (prepared.origin === 'playground' || prepared.origin === 'eval') {
      prepared.sink.trace?.({
        traceId: result.traceId,
        decision: 'escalated',
        topScore: input.retrieved?.topScore ?? null,
        inputTokens:
          (input.chat?.inputTokens ?? 0) +
          (input.additionalChatCalls ?? []).reduce((sum, call) => sum + call.inputTokens, 0) +
          (input.queryRewrite?.usage?.inputTokens ?? 0),
        outputTokens:
          (input.chat?.outputTokens ?? 0) +
          (input.additionalChatCalls ?? []).reduce((sum, call) => sum + call.outputTokens, 0) +
          (input.queryRewrite?.usage?.outputTokens ?? 0),
        costUsd: result.costUsd,
        latencyMs: this.elapsed(prepared.startedAt),
      });
    }
  }

  async abort(input: {
    prepared: PreparedChatTurn;
    partial: string;
    retrieved: RetrievalResult | null;
    toolLoop: ToolLoopState | null;
    chat: FinalizeInput['chat'];
    queryRewrite: QueryRewriteResult | null;
    additionalChatCalls?: NonNullable<FinalizeInput['additionalChatCalls']>;
  }): Promise<void> {
    const { prepared } = input;
    try {
      await this.persistence.finalize({
        workspaceId: prepared.input.workspaceId,
        botId: prepared.input.botId,
        conversationId: prepared.turn?.conversation.id ?? null,
        aiMessageId: prepared.turn?.aiMessageId ?? null,
        triggerMessageId: prepared.turn?.visitorMessage.id ?? null,
        origin: prepared.origin,
        content: input.partial,
        status: 'error',
        citations: [],
        decision: 'error',
        decisionReason: 'aborted',
        retrieval: input.retrieved === null ? [] : retrievalTrace(input.retrieved, new Set()),
        retrievalMode: input.retrieved?.retrievalMode ?? prepared.bot.retrievalMode,
        retrievalMs: input.retrieved?.retrievalMs,
        rerankingApplied: input.retrieved?.rerankingApplied,
        rerankingMs: input.retrieved?.rerankingMs,
        rerankingFailure: input.retrieved?.rerankingFailure,
        queryRewritingApplied: input.queryRewrite?.applied ?? false,
        queryRewritingMs: input.queryRewrite?.durationMs ?? 0,
        queryRewritingFailure: input.queryRewrite?.failure ?? null,
        retrievalCostUsd: input.retrieved?.retrievalCostUsd,
        topScore: input.retrieved?.topScore ?? null,
        promptVersionId: null,
        platformPromptVersion: PLATFORM_PROMPT_VERSION,
        chat: input.chat,
        additionalChatCalls: [
          ...(input.additionalChatCalls ?? []),
          ...(input.queryRewrite?.usage === null || input.queryRewrite?.usage === undefined
            ? []
            : [input.queryRewrite.usage]),
        ],
        embedding: input.retrieved === null ? null : embeddingTrace(input.retrieved, prepared.bot),
        requestSnapshot: null,
        toolCalls: input.toolLoop?.toolTraceCalls ?? [],
        ...(input.toolLoop === null ? {} : { toolTurnId: prepared.toolTurnId }),
        latencyMs: this.elapsed(prepared.startedAt),
        ttftMs: null,
        error: 'aborted',
        escalation: null,
      });
    } catch (error) {
      if (!(error instanceof AppError && error.code === 'not_found')) throw error;
    }
  }

  async reportUnexpected(state: ChatRunState, error: unknown): Promise<void> {
    const orphan = state.turn?.aiMessageId;
    if (orphan !== undefined && orphan !== null) {
      await this.persistence.markMessageError(state.input.workspaceId, orphan, '');
    }
    this.reportError(state.sink, error);
  }

  private async botUnavailable(state: ChatRunState, content: string): Promise<void> {
    const orphan = state.turn?.aiMessageId;
    if (orphan !== undefined && orphan !== null) {
      await this.persistence.markMessageError(state.input.workspaceId, orphan, content);
    }
    state.sink.error({
      code: 'bot_unavailable',
      message: 'This support bot is no longer available.',
    });
  }

  private reportError(sink: ChatRunState['sink'], error: unknown): void {
    if (error instanceof AppError) {
      const code: ErrorCode = error.code === 'not_found' ? 'bot_unavailable' : error.code;
      sink.error({ code, message: error.message });
      return;
    }
    sink.error({ code: 'internal_error', message: 'An internal error occurred.' });
  }

  private elapsed(startedAt: number): number {
    return Math.max(0, this.clock.now().getTime() - startedAt);
  }
}

function handoffReason(reason: EscalationReason): HandoffReason {
  switch (reason) {
    case 'handoff_intent':
      return 'handoff_intent';
    case 'visitor_request':
      return 'visitor_request';
    case 'no_knowledge':
    case 'top_score_below_threshold':
    case 'spend_cap_reached':
    case 'daily_spend_cap_reached':
    case 'provider_error':
    case 'unsupported_answer':
      return 'no_answer';
  }
}
