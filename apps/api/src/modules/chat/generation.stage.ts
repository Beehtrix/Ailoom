// SPDX-License-Identifier: AGPL-3.0-only
import type { Citation, ProviderKind } from '@app/shared';

import { type Clock } from '../../common/clock';
import { redactPii } from '../../common/pii-redaction';
import { type Llm } from '../../providers';
import { type BotsRepository } from '../bots';
import { type AnswerVerifier, type AnswerVerificationResult } from './answer-verifier.service';
import type {
  ChatUsage,
  GenerationOutcome,
  RetrievedChatTurn,
  ToolLoopState,
} from './chat-pipeline.types';
import { isAbort, providerErrorCode } from './chat-pipeline.utils';
import { parseCitations } from './domain/citations';
import { shouldFailOver } from './domain/fallback';
import { applyLinkPolicy, buildAllowedLinkHosts } from './domain/link-policy';
import { snapshotWithFallback } from './generation.helpers';

/** Owns provider streaming, fallback, answer verification, citations and link policy. */
export class GenerationStage {
  constructor(
    private readonly bots: BotsRepository,
    private readonly llm: Llm,
    private readonly clock: Clock,
    private readonly answerVerifier: AnswerVerifier,
  ) {}

  async run(retrievedTurn: RetrievedChatTurn, toolLoop: ToolLoopState): Promise<GenerationOutcome> {
    const { prepared } = retrievedTurn;
    const { input, bot, signal, startedAt } = prepared;
    let partial = '';
    let ttftMs: number | null = null;
    let answeredProvider = retrievedTurn.chatProvider;
    let answeredModel = retrievedTurn.chatModel;
    let answeredCredentialId = retrievedTurn.chatCredentialId;
    let answerVerification: AnswerVerificationResult | null = null;
    let decisionReason: string | null = null;
    const fallbackFailure: { failed: boolean; snapshot: unknown } = {
      failed: false,
      snapshot: null,
    };
    let currentChatUsage: ChatUsage = {
      provider: answeredProvider,
      model: answeredModel,
      inputTokens: 0,
      outputTokens: 0,
    };
    const failedChatCalls: ChatUsage[] = [];
    let activeStream: ReturnType<Llm['streamChat']> | null = null;

    try {
      let final: Awaited<ReturnType<Llm['streamChat']>['final']>;
      try {
        activeStream = this.llm.streamChat({
          workspaceId: input.workspaceId,
          credentialId: retrievedTurn.chatCredentialId as never,
          model: retrievedTurn.chatModel,
          messages: retrievedTurn.messages,
          maxOutputTokens: bot.maxOutputTokens,
          temperature: bot.temperature,
          signal,
          ...toolLoop.toolRequest,
        });
        for await (const delta of activeStream.textStream) {
          if (!bot.answerVerificationEnabled) ttftMs ??= this.elapsed(startedAt);
          partial += delta;
          if (!bot.answerVerificationEnabled && bot.piiRedactionCategories.length === 0) {
            prepared.sink.delta(delta);
          }
        }
        final = await activeStream.final;
        currentChatUsage = {
          provider: answeredProvider,
          model: answeredModel,
          inputTokens: final.inputTokens,
          outputTokens: final.outputTokens,
        };
        activeStream = null;
      } catch (primaryError) {
        if (activeStream !== null) {
          currentChatUsage = {
            provider: answeredProvider,
            model: retrievedTurn.chatModel,
            ...(activeStream.usageSnapshot?.() ?? { inputTokens: 0, outputTokens: 0 }),
          };
          activeStream = null;
        }
        if (
          bot.fallbackChatCredentialId === null ||
          bot.fallbackChatModel === null ||
          toolLoop.toolExecution.started ||
          !shouldFailOver(primaryError, ttftMs !== null, signal)
        ) {
          throw primaryError;
        }

        if (currentChatUsage.inputTokens > 0 || currentChatUsage.outputTokens > 0) {
          failedChatCalls.push(currentChatUsage);
        }
        const fallbackFrom = {
          provider: answeredProvider,
          model: retrievedTurn.chatModel,
          errorCode: providerErrorCode(primaryError),
        };
        partial = '';
        answeredProvider = ((await this.bots.credentialProvider(bot.fallbackChatCredentialId)) ??
          'unknown') as ProviderKind;
        answeredModel = bot.fallbackChatModel;
        answeredCredentialId = bot.fallbackChatCredentialId;
        currentChatUsage = {
          provider: answeredProvider,
          model: answeredModel,
          inputTokens: 0,
          outputTokens: 0,
        };

        try {
          activeStream = this.llm.streamChat({
            workspaceId: input.workspaceId,
            credentialId: bot.fallbackChatCredentialId as never,
            model: bot.fallbackChatModel,
            messages: retrievedTurn.messages,
            maxOutputTokens: bot.maxOutputTokens,
            temperature: bot.temperature,
            signal,
            ...toolLoop.toolRequest,
          });
          for await (const delta of activeStream.textStream) {
            if (!bot.answerVerificationEnabled) ttftMs ??= this.elapsed(startedAt);
            partial += delta;
            if (!bot.answerVerificationEnabled && bot.piiRedactionCategories.length === 0) {
              prepared.sink.delta(delta);
            }
          }
          final = await activeStream.final;
          currentChatUsage = {
            provider: answeredProvider,
            model: answeredModel,
            inputTokens: final.inputTokens,
            outputTokens: final.outputTokens,
          };
          activeStream = null;
        } catch (fallbackError) {
          if (activeStream !== null) {
            currentChatUsage = {
              provider: answeredProvider,
              model: answeredModel,
              ...(activeStream.usageSnapshot?.() ?? { inputTokens: 0, outputTokens: 0 }),
            };
            activeStream = null;
          }
          fallbackFailure.failed = true;
          fallbackFailure.snapshot = {
            fallbackFrom,
            fallbackErrorCode: providerErrorCode(fallbackError),
          };
          throw fallbackError;
        }
        decisionReason = 'answered_by_fallback';
        final = {
          ...final,
          requestSnapshot: snapshotWithFallback(final.requestSnapshot, fallbackFrom),
        };
      }

      if (bot.piiRedactionCategories.length > 0) {
        partial = redactPii(partial, bot.piiRedactionCategories);
      }
      if (bot.answerVerificationEnabled) {
        answerVerification = await this.answerVerifier.verify({
          workspaceId: input.workspaceId,
          credentialId: answeredCredentialId,
          provider: answeredProvider,
          model: answeredModel,
          question: redactPii(input.mode.content, bot.piiRedactionCategories),
          answer: partial,
          sources: retrievedTurn.used.map((chunk, index) => ({
            n: index + 1,
            title: redactPii(chunk.title, bot.piiRedactionCategories),
            content: redactPii(chunk.content, bot.piiRedactionCategories),
          })),
          toolEvidence: toolLoop.verificationToolEvidence.map((value) =>
            redactPii(value, bot.piiRedactionCategories),
          ),
          signal,
        });
        if (answerVerification.status !== 'supported') {
          return {
            kind: 'unsupported',
            chat: currentChatUsage,
            failedChatCalls,
            answerVerification,
            ttftMs,
          };
        }
        ttftMs ??= this.elapsed(startedAt);
        prepared.sink.delta(partial);
      }
      if (!bot.answerVerificationEnabled && bot.piiRedactionCategories.length > 0) {
        ttftMs ??= this.elapsed(startedAt);
        prepared.sink.delta(partial);
      }

      const citations = retrievedTurn.used.map((chunk, index) => ({ n: index + 1, chunk }));
      const parsed = parseCitations(
        partial,
        citations.map(({ n, chunk }): Citation => ({
          n,
          chunkId: chunk.chunkId,
          documentId: chunk.documentId,
          title: chunk.title,
          url: chunk.url,
        })),
      );
      const content = applyLinkPolicy(
        parsed.text,
        buildAllowedLinkHosts({
          usedSourceUrls: retrievedTurn.used.map((chunk) => chunk.url),
          allowedOrigins: bot.allowedOrigins,
          allowedLinkDomains: bot.allowedLinkDomains,
        }),
      );
      return {
        kind: 'complete',
        content,
        liveCheckContent: bot.answerVerificationEnabled ? '' : partial,
        citations: parsed.citations,
        requestSnapshot: toolLoop.toolExecution.started ? null : final.requestSnapshot,
        chat: currentChatUsage,
        failedChatCalls,
        answerVerification,
        decisionReason,
        ttftMs,
      };
    } catch (error) {
      if (isAbort(signal, error)) {
        return {
          kind: 'aborted',
          partial: bot.answerVerificationEnabled ? '' : partial,
          chat: currentChatUsage,
          failedChatCalls,
        };
      }
      return {
        kind: 'failed',
        error,
        chat: currentChatUsage,
        failedChatCalls,
        answerVerification,
        ttftMs,
        fallbackFailure,
      };
    }
  }

  private elapsed(startedAt: number): number {
    return Math.max(0, this.clock.now().getTime() - startedAt);
  }
}
