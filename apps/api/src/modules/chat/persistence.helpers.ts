// SPDX-License-Identifier: AGPL-3.0-only
import type { ProviderKind } from '@app/shared';

import type { BotEntity } from '../bots';
import type { RetrievalResult } from '../retrieval';

export function retrievalTrace(
  retrieved: RetrievalResult,
  usedIds: Set<string>,
): {
  chunkId: string;
  score: number;
  rank: number;
  used: boolean;
  vectorRank?: number | null;
  keywordRank?: number | null;
  fusionScore?: number;
  originalRank?: number;
  rerankScore?: number;
}[] {
  return retrieved.chunks.map((chunk) => ({
    chunkId: chunk.chunkId,
    score: chunk.score,
    rank: chunk.rank,
    used: usedIds.has(chunk.chunkId),
    ...(chunk.vectorRank === undefined ? {} : { vectorRank: chunk.vectorRank }),
    ...(chunk.keywordRank === undefined ? {} : { keywordRank: chunk.keywordRank }),
    ...(chunk.fusionScore === undefined ? {} : { fusionScore: chunk.fusionScore }),
    ...(chunk.originalRank === undefined ? {} : { originalRank: chunk.originalRank }),
    ...(chunk.rerankScore === undefined ? {} : { rerankScore: chunk.rerankScore }),
  }));
}

export function embeddingTrace(
  retrieved: RetrievalResult,
  bot: BotEntity,
): { provider: ProviderKind; model: string; tokens: number } {
  return {
    provider: retrieved.embeddingProvider as ProviderKind,
    model: bot.embeddingModel,
    tokens: retrieved.embeddingTokens,
  };
}
