// SPDX-License-Identifier: AGPL-3.0-only
import type { ProviderKind } from '@app/shared';

import { redactPii } from '../../common/pii-redaction';
import { type BotsRepository } from '../bots';
import { type RetrievalService, selectUsedChunks, type RetrievalResult } from '../retrieval';
import type { PreparedChatTurn, RetrievalOutcome } from './chat-pipeline.types';
import { isAbort } from './chat-pipeline.utils';
import { decideRetrieval } from './domain/escalation';
import { assemblePrompt } from './domain/prompt-assembly';
import { buildRetrievalQuery } from './domain/retrieval-query';
import { type QueryRewriter, type QueryRewriteResult } from './query-rewriter.service';
import { isSimpleSupportQuestion } from './simple-question-routing';

/** Routes the model, rewrites the search query, retrieves sources and assembles the prompt. */
export class RetrievalStage {
  constructor(
    private readonly bots: BotsRepository,
    private readonly retrieval: RetrievalService,
    private readonly queryRewriter: QueryRewriter,
  ) {}

  async run(prepared: PreparedChatTurn): Promise<RetrievalOutcome> {
    const { input, bot } = prepared;
    const simpleRoute =
      prepared.configuredTools.length === 0 &&
      !(input.mode.kind === 'eval' && input.mode.overrides.hasEnabledTools === true) &&
      bot.economyChatCredentialId !== null &&
      bot.economyChatModel !== null &&
      isSimpleSupportQuestion(input.mode.content);
    const chatCredentialId = simpleRoute
      ? (bot.economyChatCredentialId ?? bot.chatCredentialId)
      : bot.chatCredentialId;
    const chatModel = simpleRoute ? (bot.economyChatModel ?? bot.chatModel) : bot.chatModel;
    const modelRoutingReason = simpleRoute ? 'simple_question' : 'primary';
    const chatProvider = ((await this.bots.credentialProvider(chatCredentialId)) ??
      'unknown') as ProviderKind;

    const visitorMessages = [
      ...prepared.history.filter((entry) => entry.role === 'visitor').map((entry) => entry.content),
      input.mode.content,
    ].map((message) => redactPii(message, bot.piiRedactionCategories));
    const fallbackQuery = redactPii(
      buildRetrievalQuery(visitorMessages),
      bot.piiRedactionCategories,
    );
    const rewriteOutcome = await this.rewriteQuery(
      prepared,
      chatCredentialId,
      chatProvider,
      chatModel,
      visitorMessages,
      fallbackQuery,
    );
    if (rewriteOutcome.kind === 'aborted') return { kind: 'aborted', queryRewrite: null };
    const queryRewrite = rewriteOutcome.value;

    let retrieved: RetrievalResult;
    try {
      retrieved = await this.retrieval.retrieve(
        input.workspaceId,
        bot,
        queryRewrite.query,
        prepared.signal,
        {
          bill: false,
        },
      );
    } catch (error) {
      if (isAbort(prepared.signal, error)) return { kind: 'aborted', queryRewrite };
      return {
        kind: 'failed',
        bot,
        chatProvider,
        chatModel,
        modelRoutingReason,
        queryRewrite,
        error,
      };
    }

    const readyChunkCount =
      retrieved.chunks.length > 0
        ? retrieved.chunks.length
        : await this.retrieval.countReadyChunks(input.workspaceId, bot);
    const decision = decideRetrieval({
      readyChunkCount,
      topScore: retrieved.topScore,
      threshold: bot.retrievalThreshold,
    });
    const used = selectUsedChunks(retrieved.chunks, bot.retrievalThreshold);
    const usedIds = new Set(used.map((chunk) => chunk.chunkId));
    const sources = used.map((chunk, index) => ({
      n: index + 1,
      title: chunk.title,
      url: chunk.url,
      content: chunk.content,
    }));
    const shouldGenerate = decision.kind !== 'escalate' || prepared.configuredTools.length > 0;
    const messages = shouldGenerate ? this.buildPrompt(prepared, sources) : [];
    if (shouldGenerate) {
      prepared.sink.started({ messageId: prepared.messageId });
    }

    return {
      kind: 'ready',
      value: {
        prepared,
        chatCredentialId,
        chatModel,
        chatProvider,
        modelRoutingReason,
        queryRewrite,
        retrieved,
        decision,
        used,
        usedIds,
        messages,
      },
    };
  }

  private async rewriteQuery(
    prepared: PreparedChatTurn,
    credentialId: string,
    provider: ProviderKind,
    model: string,
    visitorMessages: string[],
    fallbackQuery: string,
  ): Promise<{ kind: 'ready'; value: QueryRewriteResult } | { kind: 'aborted' }> {
    if (!prepared.bot.queryRewritingEnabled) {
      return {
        kind: 'ready',
        value: {
          query: fallbackQuery,
          applied: false,
          durationMs: 0,
          failure: null,
          usage: null,
        },
      };
    }
    try {
      return {
        kind: 'ready',
        value: await this.queryRewriter.rewrite({
          workspaceId: prepared.input.workspaceId,
          credentialId,
          provider,
          model,
          visitorMessages,
          fallbackQuery,
          signal: prepared.signal,
        }),
      };
    } catch (error) {
      if (isAbort(prepared.signal, error)) return { kind: 'aborted' };
      return {
        kind: 'ready',
        value: {
          query: fallbackQuery,
          applied: false,
          durationMs: 0,
          failure: 'unavailable',
          usage: null,
        },
      };
    }
  }

  private buildPrompt(
    prepared: PreparedChatTurn,
    sources: { n: number; title: string; url: string | null; content: string }[],
  ) {
    const { bot, input } = prepared;
    const safe = <T extends string | null>(value: T): T =>
      (value === null ? null : redactPii(value, bot.piiRedactionCategories)) as T;
    return assemblePrompt({
      botName: safe(bot.name),
      operatorInstructions: safe(prepared.operatorInstructions),
      sources: sources.map((source) => ({
        ...source,
        title: safe(source.title),
        url: safe(source.url),
        content: safe(source.content),
      })),
      history: prepared.history.map((message) => ({ ...message, content: safe(message.content) })),
      current: safe(input.mode.content),
      toolsEnabled: prepared.configuredTools.length > 0,
      privacyRedactionEnabled: bot.piiRedactionCategories.length > 0,
    });
  }
}
