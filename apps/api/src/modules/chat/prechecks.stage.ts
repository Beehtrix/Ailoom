// SPDX-License-Identifier: AGPL-3.0-only
import { type Clock } from '../../common/clock';
import { AppError } from '../../common/errors';
import { asContactId } from '../../db/ids';
import { BotEntity, type BotsRepository } from '../bots';
import { type MessagesRepository } from '../conversations';
import { type ProcedureRuntimeService } from '../procedures';
import { type PromptsService } from '../prompts';
import { type ToolsService } from '../tools';
import { type SpendCapService } from '../usage';
import { VISITOR_MESSAGE_MAX } from './chat-orchestrator.types';
import { type ChatPersistence } from './chat-persistence.service';
import type { ChatRunState, PreparedChatTurn, PrecheckOutcome } from './chat-pipeline.types';
import { detectHandoffIntent } from './domain/handoff-intent';
import type { PromptHistoryMessage } from './domain/prompt-assembly';

/** Performs the input, conversation, bot, prompt, tool, spend and handoff gates. */
export class PrechecksStage {
  constructor(
    private readonly bots: BotsRepository,
    private readonly messages: MessagesRepository,
    private readonly persistence: ChatPersistence,
    private readonly clock: Clock,
    private readonly prompts: PromptsService,
    private readonly spendCap: SpendCapService,
    private readonly tools: ToolsService,
    private readonly procedures: ProcedureRuntimeService,
  ) {}

  async run(state: ChatRunState): Promise<PrecheckOutcome> {
    if (state.input.mode.content.length > VISITOR_MESSAGE_MAX) {
      state.sink.error({
        code: 'message_too_long',
        message: `A message may be at most ${String(VISITOR_MESSAGE_MAX)} characters.`,
      });
      return { kind: 'stop' };
    }

    if (state.input.mode.kind === 'widget') {
      state.turn = await this.persistence.beginTurn(
        state.input.workspaceId,
        state.input.mode.conversationId,
        state.input.mode.content,
      );
      state.messageId = state.turn.aiMessageId ?? state.messageId;
      state.sink.accepted({
        messageId: state.turn.visitorMessage.id,
        createdAt: state.turn.visitorMessage.createdAt.toISOString(),
      });
      // A human owns the conversation: the message is stored, the bot stays silent.
      if (state.turn.conversation.status !== 'ai') return { kind: 'stop' };
    }

    const originalBot = await this.loadBot(state.input.workspaceId, state.input.botId);
    const bot = this.applyEvalOverrides(originalBot, state);
    const evalPromptId =
      state.input.mode.kind === 'eval' ? state.input.mode.overrides.promptVersionId : undefined;
    const promptPromise =
      evalPromptId === undefined
        ? this.prompts.getActive(state.input.workspaceId, state.input.botId, bot)
        : evalPromptId === null
          ? Promise.resolve(null)
          : this.prompts.getForEval(state.input.workspaceId, state.input.botId, evalPromptId);
    const [history, prompt] = await Promise.all([this.loadHistory(state), promptPromise]);
    const operatorInstructions = prompt?.systemPrompt ?? '';
    const promptVersionId = prompt?.id ?? null;
    // Evaluation fixtures remain self-contained and never call live customer APIs.
    const enabledTools =
      state.input.mode.kind === 'eval' ||
      !(await this.tools.botModelsSupportTools(state.input.workspaceId, bot.id))
        ? []
        : await this.tools.enabledForBot(state.input.workspaceId, bot.id);
    const configuredTools =
      state.input.mode.kind === 'eval'
        ? (state.input.mode.overrides.toolDefinitions ?? []).map((tool) => ({
            ...tool,
            version: tool.version,
            responseFields: tool.responseFields.map((field) => ({
              ...field,
              visibleToVisitor: true,
            })),
          }))
        : enabledTools;
    const toolFixtures =
      state.input.mode.kind === 'eval' ? (state.input.mode.overrides.toolFixtures ?? []) : [];
    const prepared: PreparedChatTurn = {
      ...state,
      bot,
      history,
      operatorInstructions,
      promptVersionId,
      configuredTools,
      toolFixtures,
    };

    const spend =
      state.input.mode.kind === 'eval'
        ? null
        : await this.spendCap.check(state.input.workspaceId, bot, this.clock.now());
    if (spend?.state === 'reached') {
      return {
        kind: 'escalate',
        prepared,
        reason: spend.reachedCap === 'daily' ? 'daily_spend_cap_reached' : 'spend_cap_reached',
      };
    }

    if (bot.handoffEnabled && detectHandoffIntent(state.input.mode.content, bot.handoffPhrases)) {
      return { kind: 'escalate', prepared, reason: 'handoff_intent' };
    }

    if (state.input.mode.kind === 'widget' && state.turn !== null) {
      const procedure = await this.procedures.handleVisitorTurn({
        workspaceId: state.input.workspaceId,
        botId: state.input.botId,
        conversationId: state.input.mode.conversationId,
        contactId: asContactId(state.input.mode.contactId),
        message: state.input.mode.content,
        identity: state.input.mode.identity ?? null,
        signal: state.signal,
        onStarted: () => {
          state.sink.started({ messageId: state.messageId });
        },
      });
      if (procedure !== null) return { kind: 'procedure', prepared, result: procedure };
    }

    return { kind: 'continue', prepared };
  }

  private async loadBot(workspaceId: ChatRunState['input']['workspaceId'], botId: string) {
    const bot = await this.bots.findById(workspaceId, botId);
    if (bot?.deletedAt !== null) throw new AppError('not_found');
    return bot;
  }

  private applyEvalOverrides(originalBot: BotEntity, state: ChatRunState): BotEntity {
    if (state.input.mode.kind !== 'eval') return originalBot;
    const overrides = state.input.mode.overrides;
    return Object.assign(new BotEntity(), originalBot, {
      chatCredentialId: overrides.chatCredentialId ?? originalBot.chatCredentialId,
      chatModel: overrides.chatModel ?? originalBot.chatModel,
      economyChatCredentialId:
        overrides.economyChatCredentialId !== undefined
          ? overrides.economyChatCredentialId
          : originalBot.economyChatCredentialId,
      economyChatModel:
        overrides.economyChatModel !== undefined
          ? overrides.economyChatModel
          : originalBot.economyChatModel,
      retrievalThreshold: overrides.retrievalThreshold ?? originalBot.retrievalThreshold,
      retrievalMode: overrides.retrievalMode ?? originalBot.retrievalMode,
      rerankingEnabled: overrides.rerankingEnabled ?? originalBot.rerankingEnabled,
      queryRewritingEnabled: overrides.queryRewritingEnabled ?? originalBot.queryRewritingEnabled,
      answerVerificationEnabled:
        overrides.answerVerificationEnabled ?? originalBot.answerVerificationEnabled,
    });
  }

  private async loadHistory(state: ChatRunState): Promise<PromptHistoryMessage[]> {
    if (state.input.mode.kind === 'playground' || state.input.mode.kind === 'eval') {
      return state.input.mode.history.map((entry) => ({
        role: entry.role,
        content: entry.content,
      }));
    }
    if (state.turn === null) return [];
    const rows = await this.messages.listForConversation(
      state.input.workspaceId,
      state.turn.conversation.id,
    );
    return rows
      .filter(
        (row) =>
          row.status === 'complete' &&
          row.id !== state.turn?.visitorMessage.id &&
          row.id !== state.turn?.aiMessageId &&
          (row.role === 'visitor' || row.role === 'ai' || row.role === 'agent'),
      )
      .map((row) => ({
        role: row.role as PromptHistoryMessage['role'],
        content: row.content,
      }));
  }
}
