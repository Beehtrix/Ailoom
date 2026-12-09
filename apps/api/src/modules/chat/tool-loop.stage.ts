// SPDX-License-Identifier: AGPL-3.0-only
import type { EvalToolDefinition, EvalToolFixture, TraceToolCall } from '@app/shared';

import { AppError } from '../../common/errors';
import { redactPii, redactUnknown } from '../../common/pii-redaction';
import type { ProviderToolDefinition } from '../../providers';
import { type ToolsService, validateToolArguments } from '../tools';
import type { PreparedChatTurn, RetrievedChatTurn, ToolLoopState } from './chat-pipeline.types';

/** Builds provider function definitions and owns per-turn tool limits, traces and evidence. */
export class ToolLoopStage {
  constructor(private readonly tools: ToolsService) {}

  prepare(retrievedTurn: RetrievedChatTurn): ToolLoopState {
    const { prepared } = retrievedTurn;
    const { input, bot } = prepared;
    const toolCallsByName = new Map<string, number>();
    const toolTraceCalls: TraceToolCall[] = [];
    const verificationToolEvidence: string[] = [];
    const consumedEvalFixtures = new Set<number>();
    const toolExecution = { started: false, progressSent: false };
    const providerTools: Record<string, ProviderToolDefinition> = Object.fromEntries(
      prepared.configuredTools.map((configuredTool) => [
        configuredTool.name,
        {
          description: redactPii(
            [
              configuredTool.description,
              `Use when: ${configuredTool.useWhen}`,
              `Never use when: ${configuredTool.neverUse}`,
              `If the call fails: ${configuredTool.failureBehavior}`,
              'If the result contains _toolFailure=true, the external lookup failed. Follow the failure instructions above, use only other reliable context, say you could not verify the result when needed, and do not invent a tool result or retry.',
              `You may receive these fields: ${configuredTool.responseFields
                .filter((field) => field.visibleToVisitor)
                .map((field) => `${field.name} (${field.description})`)
                .join(', ')}`,
              'Do not send other visitor information to this tool.',
            ].join('\n'),
            bot.piiRedactionCategories,
          ),
          inputSchema: redactUnknown(
            this.tools.toModelSchema(configuredTool),
            bot.piiRedactionCategories,
          ) as ProviderToolDefinition['inputSchema'],
          execute: async (toolInput: unknown) => {
            const calls = (toolCallsByName.get(configuredTool.name) ?? 0) + 1;
            if (calls > configuredTool.maxCalls) throw new AppError('validation_failed');
            toolCallsByName.set(configuredTool.name, calls);
            toolExecution.started = true;
            if (!toolExecution.progressSent) {
              prepared.sink.toolProgress?.();
              toolExecution.progressSent = true;
            }
            if (input.mode.kind === 'eval') {
              return this.executeFixture(
                configuredTool,
                toolInput,
                prepared,
                consumedEvalFixtures,
                toolTraceCalls,
                verificationToolEvidence,
              );
            }
            try {
              const result = await this.tools.executeByName(
                input.workspaceId,
                bot.id,
                prepared.turn?.conversation.id ?? null,
                prepared.toolTurnId,
                configuredTool.id,
                configuredTool.name,
                configuredTool.version,
                redactUnknown(toolInput, bot.piiRedactionCategories),
                input.mode.kind === 'widget' ? (input.mode.identity ?? null) : null,
                prepared.signal,
                toolTraceCalls,
              );
              const safeResult = redactUnknown(result, bot.piiRedactionCategories) as Record<
                string,
                unknown
              >;
              verificationToolEvidence.push(...visibleToolEvidence(configuredTool, safeResult));
              return safeResult;
            } catch (error) {
              // Remote tool failures are a bounded model result; cancellation and local policy
              // errors remain fail-closed.
              if (
                prepared.signal.aborted ||
                !(error instanceof AppError) ||
                error.code !== 'internal_error'
              ) {
                throw error;
              }
              return { _toolFailure: true };
            }
          },
        },
      ]),
    );
    const toolRequest: ToolLoopState['toolRequest'] =
      Object.keys(providerTools).length === 0
        ? {}
        : { tools: providerTools, maxToolCalls: 3, maxSteps: 4 };
    return { toolRequest, toolExecution, toolTraceCalls, verificationToolEvidence };
  }

  private executeFixture(
    tool: EvalToolDefinition,
    rawArguments: unknown,
    prepared: PreparedChatTurn,
    consumed: Set<number>,
    traceCalls: TraceToolCall[],
    evidence: string[],
  ): Record<string, unknown> {
    const startedAt = Date.now();
    const summary: TraceToolCall = {
      name: tool.name,
      toolVersion: tool.version,
      inputFields: tool.inputs
        .filter(
          (field) =>
            rawArguments !== null &&
            typeof rawArguments === 'object' &&
            !Array.isArray(rawArguments) &&
            Object.prototype.hasOwnProperty.call(rawArguments, field.name),
        )
        .map((field) => field.name),
      outputFields: [],
      status: 'failed',
      durationMs: 0,
    };
    traceCalls.push(summary);
    try {
      const result = redactUnknown(
        executeEvalFixture(tool, rawArguments, prepared.toolFixtures, consumed),
        prepared.bot.piiRedactionCategories,
      ) as Record<string, unknown>;
      evidence.push(...visibleToolEvidence(tool, result));
      summary.status = 'complete';
      summary.outputFields = Object.keys(result);
      return result;
    } finally {
      summary.durationMs = Math.max(0, Date.now() - startedAt);
    }
  }
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) =>
      a.localeCompare(b),
    );
    return `{${entries.map(([key, entry]) => `${JSON.stringify(key)}:${stableJson(entry)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function executeEvalFixture(
  tool: Pick<EvalToolDefinition, 'name' | 'inputs' | 'responseFields'>,
  rawArguments: unknown,
  fixtures: EvalToolFixture[],
  consumed: Set<number>,
): Record<string, unknown> {
  const validatedArguments = validateToolArguments(tool, rawArguments);
  const fixtureIndex = fixtures.findIndex((fixture, index) => {
    if (consumed.has(index) || fixture.toolName !== tool.name) return false;
    const fixtureArguments = validateToolArguments(tool, fixture.arguments);
    return stableJson(fixtureArguments) === stableJson(validatedArguments);
  });
  if (fixtureIndex < 0) throw new AppError('validation_failed');
  const fixture = fixtures[fixtureIndex];
  if (fixture === undefined) throw new AppError('validation_failed');
  consumed.add(fixtureIndex);
  const visibleFields = new Set(tool.responseFields.map((field) => field.name));
  for (const [name, value] of Object.entries(fixture.result)) {
    const scalar =
      typeof value === 'string' ||
      typeof value === 'boolean' ||
      (typeof value === 'number' && Number.isFinite(value));
    if (
      !visibleFields.has(name) ||
      !scalar ||
      (typeof value === 'string' && value.length > 1_000)
    ) {
      throw new AppError('validation_failed');
    }
  }
  return fixture.result;
}

function visibleToolEvidence(
  tool: {
    name: string;
    responseFields: readonly { name: string; visibleToVisitor?: boolean }[];
  },
  result: unknown,
): string[] {
  if (result === null || typeof result !== 'object' || Array.isArray(result)) return [];
  const allowed = new Set(
    tool.responseFields
      .filter((field) => field.visibleToVisitor !== false)
      .map((field) => field.name),
  );
  return Object.entries(result)
    .filter(
      ([name, value]) =>
        allowed.has(name) &&
        (typeof value === 'string' ||
          typeof value === 'boolean' ||
          (typeof value === 'number' && Number.isFinite(value))),
    )
    .slice(0, 20)
    .map(([name, value]) => `${tool.name}.${name}: ${String(value).slice(0, 500)}`);
}
