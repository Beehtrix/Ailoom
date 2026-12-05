// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { createProcedureConfigSchema, procedureSimulationScenarioSchema } from './procedures.js';

const procedure: z.input<typeof createProcedureConfigSchema> = {
  name: 'change_order_address',
  description: 'Update an eligible order address after visitor confirmation.',
  triggerPhrases: ['change my order address'],
  variables: [
    { name: 'orderId', type: 'string', maxLength: 80 },
    { name: 'address', type: 'string', maxLength: 300 },
    { name: 'orderStatus', type: 'string', maxLength: 30 },
  ],
  knowledgeSourceIds: [],
  steps: [
    { type: 'collect', variable: 'orderId', prompt: 'What is your order ID?' },
    { type: 'collect', variable: 'address', prompt: 'What is the new delivery address?' },
    {
      type: 'read',
      toolId: '33333333-3333-4333-8333-333333333333',
      toolVersion: 1,
      arguments: { orderId: { source: 'variable', variable: 'orderId' } },
      outputVariable: 'orderStatus',
      outputField: 'fulfillment_status',
    },
    { type: 'confirm', prompt: 'Confirm I should use the new address?' },
    {
      type: 'act',
      actionId: '44444444-4444-4444-8444-444444444444',
      actionVersion: 2,
      arguments: {
        orderId: { source: 'variable', variable: 'orderId' },
        address: { source: 'variable', variable: 'address' },
      },
    },
    { type: 'verify' },
    { type: 'finish', message: 'The address change has been verified.' },
  ],
};

describe('procedure config schema', () => {
  it('accepts typed variables and the bounded task step vocabulary', () => {
    expect(createProcedureConfigSchema.safeParse(procedure).success).toBe(true);
  });

  it('accepts bounded external wait steps and rejects an unbounded event type', () => {
    const waiting = {
      ...procedure,
      steps: [
        { type: 'wait' as const, eventType: 'order.status_changed', timeoutMinutes: 120 },
        { type: 'finish' as const, message: 'The order update is complete.' },
      ],
    };
    expect(createProcedureConfigSchema.parse(waiting).steps[0]).toMatchObject({ retryBudget: 3 });
    expect(
      createProcedureConfigSchema.safeParse({
        ...waiting,
        steps: [
          { type: 'wait', eventType: 'Order Status!', timeoutMinutes: 120 },
          waiting.steps[1],
        ],
      }).success,
    ).toBe(false);
  });

  it('rejects undeclared variable references rather than allowing guessed arguments', () => {
    const invalid = {
      ...procedure,
      steps: procedure.steps.map((step, index) =>
        index === 4
          ? {
              type: 'act' as const,
              actionId: '44444444-4444-4444-8444-444444444444',
              actionVersion: 2,
              arguments: {
                orderId: { source: 'variable' as const, variable: 'orderId' },
                address: { source: 'variable' as const, variable: 'uncollectedAddress' },
              },
            }
          : step,
      ),
    };
    expect(createProcedureConfigSchema.safeParse(invalid).success).toBe(false);
  });

  it('rejects backward or out-of-range condition branches', () => {
    const invalid = {
      ...procedure,
      steps: procedure.steps.map((step, index) =>
        index === 2
          ? {
              type: 'condition' as const,
              variable: 'orderStatus',
              operator: 'equals' as const,
              value: 'eligible',
              thenStep: 1,
              elseStep: 9,
            }
          : step,
      ),
    };
    expect(createProcedureConfigSchema.safeParse(invalid).success).toBe(false);
  });

  it('requires a terminal handoff or finish and unique triggers', () => {
    expect(
      createProcedureConfigSchema.safeParse({
        ...procedure,
        triggerPhrases: ['change my order address', 'CHANGE MY ORDER ADDRESS'],
      }).success,
    ).toBe(false);
    expect(
      createProcedureConfigSchema.safeParse({
        ...procedure,
        steps: procedure.steps.slice(0, -1),
      }).success,
    ).toBe(false);
  });

  it('supports typed enums and deterministic branches', () => {
    expect(
      createProcedureConfigSchema.safeParse({
        ...procedure,
        variables: [
          ...procedure.variables,
          { name: 'choice', type: 'enum', options: ['yes', 'no'] },
        ],
        steps: [
          ...procedure.steps.slice(0, 2),
          {
            type: 'condition',
            variable: 'orderId',
            operator: 'is_set',
            thenStep: 3,
            elseStep: 4,
          },
          { type: 'handoff', message: 'A teammate will take a look.' },
          { type: 'finish', message: 'The task is complete.' },
        ],
      }).success,
    ).toBe(true);
  });

  it('defaults collected values to sensitive and requires explicit opt-in to display them', () => {
    const parsed = createProcedureConfigSchema.parse(procedure);
    expect(parsed.variables.every((variable) => variable.sensitive)).toBe(true);
    expect(
      createProcedureConfigSchema
        .parse({
          ...procedure,
          variables: procedure.variables.map((variable) => ({ ...variable, sensitive: false })),
        })
        .variables.every((variable) => !variable.sensitive),
    ).toBe(true);
  });

  it('rejects condition comparisons whose value type differs from the variable', () => {
    const invalid = {
      ...procedure,
      variables: procedure.variables.map((variable) =>
        variable.name === 'orderId' ? { name: 'orderId', type: 'number' as const } : variable,
      ),
      steps: procedure.steps.map((step, index) =>
        index === 0
          ? {
              type: 'condition' as const,
              variable: 'orderId',
              operator: 'equals' as const,
              value: 'eligible',
              thenStep: 1,
              elseStep: 2,
            }
          : step,
      ),
    };
    expect(createProcedureConfigSchema.safeParse(invalid).success).toBe(false);
  });

  it('caps procedures at the runtime transition limit', () => {
    const invalid = {
      ...procedure,
      steps: [
        ...Array.from({ length: 20 }, (_, index) => ({
          type: 'collect' as const,
          variable: 'address',
          prompt: `Provide value ${String(index + 1)}`,
        })),
        { type: 'finish' as const, message: 'Done.' },
      ],
    };
    expect(createProcedureConfigSchema.safeParse(invalid).success).toBe(false);
  });

  it('validates bounded simulation turns and requires a status assertion for selected procedures', () => {
    const valid = {
      name: 'verified order update',
      identityVerified: true,
      turns: [{ role: 'visitor', content: 'change my order address' }],
      actionFixtures: [
        {
          actionId: '44444444-4444-4444-8444-444444444444',
          version: 2,
          ownerMatches: true,
          eligible: true,
          outcome: 'verified',
        },
      ],
      expected: {
        selected: true,
        status: 'completed',
        actionIds: ['44444444-4444-4444-8444-444444444444'],
      },
    };
    expect(procedureSimulationScenarioSchema.safeParse(valid).success).toBe(true);
    expect(
      procedureSimulationScenarioSchema.safeParse({
        ...valid,
        expected: { selected: true },
      }).success,
    ).toBe(false);
    expect(
      procedureSimulationScenarioSchema.safeParse({
        ...valid,
        turns: Array.from({ length: 21 }, () => ({ role: 'visitor', content: 'hello' })),
      }).success,
    ).toBe(false);
  });
});
