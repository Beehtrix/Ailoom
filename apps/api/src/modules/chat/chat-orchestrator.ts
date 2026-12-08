// SPDX-License-Identifier: AGPL-3.0-only
import { Injectable } from '@nestjs/common';

import { ActiveStreams } from '../../common/active-streams';
import { Clock } from '../../common/clock';
import { newId } from '../../common/ids';
import { Llm } from '../../providers';
import { BotsRepository } from '../bots';
import { MessagesRepository } from '../conversations';
import { ProcedureRuntimeService } from '../procedures';
import { PromptsService } from '../prompts';
import { RetrievalService } from '../retrieval';
import { ToolsService } from '../tools';
import { SpendCapService } from '../usage';
import type { AnswerSink } from './answer-sink';
import { AnswerVerifier } from './answer-verifier.service';
import type { OrchestratorInput } from './chat-orchestrator.types';
import { ChatPersistence } from './chat-persistence.service';
import type { ChatRunState } from './chat-pipeline.types';
import { providerErrorCode } from './chat-pipeline.utils';
import { GenerationStage } from './generation.stage';
import { PersistenceStage } from './persistence.stage';
import { PrechecksStage } from './prechecks.stage';
import { QueryRewriter } from './query-rewriter.service';
import { RetrievalStage } from './retrieval.stage';
import { ToolLoopStage } from './tool-loop.stage';

export { VISITOR_MESSAGE_MAX } from './chat-orchestrator.types';
export type { OrchestratorInput } from './chat-orchestrator.types';

/** Composes the chat stages and owns stream cancellation and their terminal routing. */
@Injectable()
export class ChatOrchestrator {
  private readonly prechecks: PrechecksStage;
  private readonly retrievalStage: RetrievalStage;
  private readonly toolLoopStage: ToolLoopStage;
  private readonly generationStage: GenerationStage;
  private readonly persistenceStage: PersistenceStage;

  constructor(
    bots: BotsRepository,
    messages: MessagesRepository,
    persistence: ChatPersistence,
    prompts: PromptsService,
    retrieval: RetrievalService,
    spendCap: SpendCapService,
    llm: Llm,
    private readonly clock: Clock,
    private readonly activeStreams: ActiveStreams,
    tools: ToolsService,
    procedures: ProcedureRuntimeService,
    queryRewriter: QueryRewriter,
    answerVerifier: AnswerVerifier,
  ) {
    this.prechecks = new PrechecksStage(
      bots,
      messages,
      persistence,
      clock,
      prompts,
      spendCap,
      tools,
      procedures,
    );
    this.retrievalStage = new RetrievalStage(bots, retrieval, queryRewriter);
    this.toolLoopStage = new ToolLoopStage(tools);
    this.generationStage = new GenerationStage(bots, llm, clock, answerVerifier);
    this.persistenceStage = new PersistenceStage(persistence, bots, clock);
  }

  async handle(input: OrchestratorInput, sink: AnswerSink): Promise<void> {
    const startedAt = this.clock.now().getTime();
    const controller = new AbortController();
    const forwardAbort = (): void => {
      controller.abort();
    };
    if (input.signal.aborted) controller.abort();
    else input.signal.addEventListener('abort', forwardAbort, { once: true });
    const state: ChatRunState = {
      input,
      sink,
      startedAt,
      toolTurnId: newId(),
      signal: controller.signal,
      origin: input.mode.kind,
      turn: null,
      messageId: newId(),
    };
    const unregister =
      input.mode.kind === 'widget'
        ? this.activeStreams.register(input.mode.conversationId, controller)
        : (): void => undefined;

    try {
      const precheck = await this.prechecks.run(state);
      if (precheck.kind === 'stop') return;
      const prepared = precheck.prepared;
      if (precheck.kind === 'escalate') {
        await this.persistenceStage.escalate({
          prepared,
          retrieved: null,
          usedIds: new Set(),
          reason: precheck.reason,
          chat: null,
          error: null,
          requestSnapshot: null,
          ttftMs: null,
        });
        return;
      }
      if (precheck.kind === 'procedure') {
        await this.persistenceStage.completeProcedure(prepared, precheck.result);
        return;
      }

      const retrieval = await this.retrievalStage.run(prepared);
      if (retrieval.kind === 'aborted') {
        await this.persistenceStage.abort({
          prepared,
          partial: '',
          retrieved: null,
          toolLoop: null,
          chat: null,
          queryRewrite: retrieval.queryRewrite,
        });
        return;
      }
      if (retrieval.kind === 'failed') {
        await this.persistenceStage.escalate({
          prepared,
          retrieved: null,
          usedIds: new Set(),
          reason: 'provider_error',
          chat: {
            provider: retrieval.chatProvider,
            model: retrieval.chatModel,
            inputTokens: 0,
            outputTokens: 0,
          },
          error: providerErrorCode(retrieval.error),
          requestSnapshot: null,
          ttftMs: null,
          queryRewrite: retrieval.queryRewrite,
          modelRoutingReason: retrieval.modelRoutingReason,
        });
        return;
      }

      const retrievedTurn = retrieval.value;
      if (retrievedTurn.decision.kind === 'escalate' && prepared.configuredTools.length === 0) {
        await this.persistenceStage.escalate({
          prepared,
          retrieved: retrievedTurn.retrieved,
          usedIds: retrievedTurn.usedIds,
          reason: retrievedTurn.decision.reason,
          chat: null,
          error: null,
          requestSnapshot: null,
          ttftMs: null,
          queryRewrite: retrievedTurn.queryRewrite,
          modelRoutingReason: retrievedTurn.modelRoutingReason,
        });
        return;
      }

      const toolLoop = this.toolLoopStage.prepare(retrievedTurn);
      const generation = await this.generationStage.run(retrievedTurn, toolLoop);
      if (generation.kind === 'complete') {
        await this.persistenceStage.completeAnswer(retrievedTurn, toolLoop, generation);
      } else if (generation.kind === 'unsupported') {
        await this.persistenceStage.escalate({
          prepared,
          retrieved: retrievedTurn.retrieved,
          usedIds: retrievedTurn.usedIds,
          reason: 'unsupported_answer',
          chat: generation.chat,
          additionalChatCalls: [
            ...generation.failedChatCalls,
            ...(generation.answerVerification.usage === null
              ? []
              : [generation.answerVerification.usage]),
          ],
          error: null,
          requestSnapshot: null,
          ttftMs: generation.ttftMs,
          decisionReason: `answer_verification_${generation.answerVerification.status}`,
          queryRewrite: retrievedTurn.queryRewrite,
          toolTurnId: prepared.toolTurnId,
          toolCalls: toolLoop.toolTraceCalls,
          answerVerification: generation.answerVerification,
          modelRoutingReason: retrievedTurn.modelRoutingReason,
        });
      } else if (generation.kind === 'aborted') {
        await this.persistenceStage.abort({
          prepared,
          partial: generation.partial,
          retrieved: retrievedTurn.retrieved,
          toolLoop,
          chat: generation.chat,
          queryRewrite: retrievedTurn.queryRewrite,
          additionalChatCalls: generation.failedChatCalls,
        });
      } else {
        await this.persistenceStage.escalate({
          prepared,
          retrieved: retrievedTurn.retrieved,
          usedIds: retrievedTurn.usedIds,
          reason: 'provider_error',
          chat: generation.chat,
          error: providerErrorCode(generation.error),
          requestSnapshot: generation.fallbackFailure.failed
            ? generation.fallbackFailure.snapshot
            : null,
          ttftMs: generation.ttftMs,
          queryRewrite: retrievedTurn.queryRewrite,
          answerVerification: generation.answerVerification,
          additionalChatCalls: generation.failedChatCalls,
          modelRoutingReason: retrievedTurn.modelRoutingReason,
          toolTurnId: prepared.toolTurnId,
          toolCalls: toolLoop.toolTraceCalls,
          ...(generation.fallbackFailure.failed ? { decisionReason: 'fallback_failed' } : {}),
        });
      }
    } catch (error) {
      await this.persistenceStage.reportUnexpected(state, error);
    } finally {
      unregister();
      input.signal.removeEventListener('abort', forwardAbort);
    }
  }
}
