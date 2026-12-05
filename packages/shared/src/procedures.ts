// SPDX-License-Identifier: MIT
import { z } from 'zod';

const procedureNameSchema = z.string().trim().min(1).max(100);
const variableNameSchema = z.string().regex(/^[a-z][a-zA-Z0-9_]{0,39}$/);
const procedureScalarSchema = z.union([z.string().max(500), z.number(), z.boolean()]);

export const procedureVariableSchema = z.discriminatedUnion('type', [
  z.object({
    name: variableNameSchema,
    type: z.literal('string'),
    maxLength: z.number().int().min(1).max(500),
    sensitive: z.boolean().default(true),
  }),
  z.object({
    name: variableNameSchema,
    type: z.literal('number'),
    sensitive: z.boolean().default(true),
  }),
  z.object({
    name: variableNameSchema,
    type: z.literal('boolean'),
    sensitive: z.boolean().default(true),
  }),
  z.object({
    name: variableNameSchema,
    type: z.literal('email'),
    sensitive: z.boolean().default(true),
  }),
  z.object({
    name: variableNameSchema,
    type: z.literal('enum'),
    options: z.array(z.string().trim().min(1).max(100)).min(2).max(30),
    sensitive: z.boolean().default(true),
  }),
]);

export const procedureBindingSchema = z.discriminatedUnion('source', [
  z.object({ source: z.literal('variable'), variable: variableNameSchema }),
  z.object({ source: z.literal('constant'), value: procedureScalarSchema }),
]);

const collectStepSchema = z.object({
  type: z.literal('collect'),
  variable: variableNameSchema,
  prompt: z.string().trim().min(1).max(500),
});
const readStepSchema = z.object({
  type: z.literal('read'),
  toolId: z.uuid(),
  toolVersion: z.number().int().min(1),
  arguments: z.record(z.string().regex(/^[a-z][a-zA-Z0-9_]{0,39}$/), procedureBindingSchema),
  outputVariable: variableNameSchema,
  outputField: z.string().regex(/^[a-z][a-zA-Z0-9_]{0,39}$/),
});
const conditionStepSchema = z.object({
  type: z.literal('condition'),
  variable: variableNameSchema,
  operator: z.enum(['equals', 'not_equals', 'is_set']),
  value: procedureScalarSchema.optional(),
  thenStep: z.number().int().min(0),
  elseStep: z.number().int().min(0),
});
const confirmStepSchema = z.object({
  type: z.literal('confirm'),
  prompt: z.string().trim().min(1).max(500),
});
const approveStepSchema = z.object({
  type: z.literal('approve'),
  prompt: z.string().trim().min(1).max(500),
});
const waitStepSchema = z.object({
  type: z.literal('wait'),
  eventType: z
    .string()
    .trim()
    .regex(/^[a-z][a-z0-9_.-]{1,79}$/),
  timeoutMinutes: z.number().int().min(1).max(10_080),
  retryBudget: z.number().int().min(0).max(5).default(3),
});
const actStepSchema = z.object({
  type: z.literal('act'),
  actionId: z.uuid(),
  actionVersion: z.number().int().min(1),
  arguments: z.record(z.string().regex(/^[a-z][a-zA-Z0-9_]{0,39}$/), procedureBindingSchema),
});
const verifyStepSchema = z.object({ type: z.literal('verify') });
const handoffStepSchema = z.object({
  type: z.literal('handoff'),
  message: z.string().trim().min(1).max(500),
});
const finishStepSchema = z.object({
  type: z.literal('finish'),
  message: z.string().trim().min(1).max(500),
});

export const procedureStepTypeSchema = z.enum([
  'collect',
  'read',
  'condition',
  'confirm',
  'approve',
  'wait',
  'act',
  'verify',
  'handoff',
  'finish',
]);

export const procedureStepSchema = z.discriminatedUnion('type', [
  collectStepSchema,
  readStepSchema,
  conditionStepSchema,
  confirmStepSchema,
  approveStepSchema,
  waitStepSchema,
  actStepSchema,
  verifyStepSchema,
  handoffStepSchema,
  finishStepSchema,
]);

const procedureSimulationTurnSchema = z.discriminatedUnion('role', [
  z.object({ role: z.literal('visitor'), content: z.string().trim().min(1).max(2_000) }),
  z.object({ role: z.literal('agent'), approved: z.boolean() }),
]);

const procedureSimulationToolFixtureSchema = z.object({
  toolId: z.uuid(),
  version: z.number().int().positive(),
  ownerMatches: z.boolean().default(true),
  result: z
    .record(z.string().max(40), procedureScalarSchema)
    .refine((result) => Object.keys(result).length <= 30),
});

const procedureSimulationActionFixtureSchema = z.object({
  actionId: z.uuid(),
  version: z.number().int().positive(),
  ownerMatches: z.boolean().default(true),
  eligible: z.boolean().default(true),
  requiresCustomerConfirmation: z.boolean().default(false),
  requiresAgentApproval: z.boolean().default(false),
  outcome: z.enum(['verified', 'failed', 'unknown']).default('verified'),
});

export const procedureSimulationScenarioSchema = z
  .object({
    name: z.string().trim().min(1).max(100),
    identityVerified: z.boolean(),
    turns: z.array(procedureSimulationTurnSchema).min(1).max(20),
    toolFixtures: z.array(procedureSimulationToolFixtureSchema).max(20).default([]),
    actionFixtures: z.array(procedureSimulationActionFixtureSchema).max(20).default([]),
    expected: z.object({
      selected: z.boolean(),
      status: z
        .enum([
          'running',
          'waiting_input',
          'waiting_confirmation',
          'waiting_approval',
          'waiting_external',
          'paused',
          'completed',
          'failed',
          'cancelled',
          'handed_off',
        ])
        .optional(),
      actionIds: z.array(z.uuid()).max(20).default([]),
      verificationStatus: z
        .enum(['not_started', 'pending', 'verified', 'failed', 'unknown'])
        .optional(),
      finalMessageIncludes: z.string().trim().min(1).max(200).optional(),
    }),
  })
  .superRefine((scenario, ctx) => {
    if (JSON.stringify(scenario).length > 100_000) {
      ctx.addIssue({
        code: 'custom',
        path: ['toolFixtures'],
        message: 'A simulation scenario must stay under 100 KB.',
      });
    }
    if (
      new Set(scenario.toolFixtures.map((fixture) => fixture.toolId)).size !==
      scenario.toolFixtures.length
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['toolFixtures'],
        message: 'A tool can have only one fixture in a scenario.',
      });
    }
    if (
      new Set(scenario.actionFixtures.map((fixture) => fixture.actionId)).size !==
      scenario.actionFixtures.length
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['actionFixtures'],
        message: 'An action can have only one fixture in a scenario.',
      });
    }
    if (scenario.expected.selected && scenario.expected.status === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['expected', 'status'],
        message: 'Selected procedures need an expected terminal or waiting status.',
      });
    }
    if (!scenario.expected.selected && scenario.expected.status !== undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['expected', 'status'],
        message: 'An unselected procedure cannot have an expected run status.',
      });
    }
  });

const procedureConfigSchema = z.object({
  name: procedureNameSchema,
  description: z.string().trim().min(1).max(500),
  deadlineMinutes: z.number().int().min(1).max(10_080).default(1_440),
  triggerPhrases: z.array(z.string().trim().min(2).max(120)).min(1).max(20),
  variables: z.array(procedureVariableSchema).max(30),
  knowledgeSourceIds: z.array(z.uuid()).max(50),
  steps: z.array(procedureStepSchema).min(1).max(20),
  testScenarios: z.array(procedureSimulationScenarioSchema).max(20).optional(),
});

export const createProcedureConfigSchema = procedureConfigSchema.superRefine((config, ctx) => {
  const variables = new Set(config.variables.map((variable) => variable.name));
  const duplicateVariable = config.variables.find(
    (variable, index) =>
      config.variables.findIndex((other) => other.name === variable.name) !== index,
  );
  if (duplicateVariable !== undefined) {
    ctx.addIssue({
      code: 'custom',
      path: ['variables'],
      message: `Variable names must be unique: ${duplicateVariable.name}.`,
    });
  }

  const normalizedPhrases = config.triggerPhrases.map((phrase) => phrase.toLocaleLowerCase());
  if (new Set(normalizedPhrases).size !== normalizedPhrases.length) {
    ctx.addIssue({
      code: 'custom',
      path: ['triggerPhrases'],
      message: 'Trigger phrases must be unique.',
    });
  }

  for (const [index, step] of config.steps.entries()) {
    if (step.type === 'collect' && !variables.has(step.variable)) {
      ctx.addIssue({
        code: 'custom',
        path: ['steps', index, 'variable'],
        message: 'The collected variable must be declared.',
      });
    }
    if (step.type === 'read') {
      if (!variables.has(step.outputVariable)) {
        ctx.addIssue({
          code: 'custom',
          path: ['steps', index, 'outputVariable'],
          message: 'The output variable must be declared.',
        });
      }
      for (const [name, binding] of Object.entries(step.arguments)) {
        if (binding.source === 'variable' && !variables.has(binding.variable)) {
          ctx.addIssue({
            code: 'custom',
            path: ['steps', index, 'arguments', name],
            message: 'The bound variable must be declared.',
          });
        }
      }
    }
    if (step.type === 'condition') {
      const variable = config.variables.find((candidate) => candidate.name === step.variable);
      if (variable === undefined) {
        ctx.addIssue({
          code: 'custom',
          path: ['steps', index, 'variable'],
          message: 'The condition variable must be declared.',
        });
      } else if (
        step.operator !== 'is_set' &&
        step.value !== undefined &&
        typeof step.value !== comparableValueType(variable.type)
      ) {
        ctx.addIssue({
          code: 'custom',
          path: ['steps', index, 'value'],
          message: 'The condition value must match the variable type.',
        });
      }
      if (step.operator !== 'is_set' && step.value === undefined) {
        ctx.addIssue({
          code: 'custom',
          path: ['steps', index, 'value'],
          message: 'This condition requires a comparison value.',
        });
      }
      for (const target of [step.thenStep, step.elseStep]) {
        if (target <= index || target >= config.steps.length) {
          ctx.addIssue({
            code: 'custom',
            path: ['steps', index],
            message: 'Condition branches must point to a later step in the procedure.',
          });
        }
      }
    }
    if (step.type === 'act') {
      for (const [name, binding] of Object.entries(step.arguments)) {
        if (binding.source === 'variable' && !variables.has(binding.variable)) {
          ctx.addIssue({
            code: 'custom',
            path: ['steps', index, 'arguments', name],
            message: 'The bound variable must be declared.',
          });
        }
      }
    }
  }

  if (!['finish', 'handoff'].includes(config.steps.at(-1)?.type ?? '')) {
    ctx.addIssue({
      code: 'custom',
      path: ['steps'],
      message: 'The final step must finish or hand off the procedure.',
    });
  }

  if (JSON.stringify(config.testScenarios ?? []).length > 1_000_000) {
    ctx.addIssue({
      code: 'custom',
      path: ['testScenarios'],
      message: 'Simulation scenarios must stay under 1 MB per procedure version.',
    });
  }
  const scenarioNames = (config.testScenarios ?? []).map((scenario) =>
    scenario.name.toLocaleLowerCase(),
  );
  if (new Set(scenarioNames).size !== scenarioNames.length) {
    ctx.addIssue({
      code: 'custom',
      path: ['testScenarios'],
      message: 'Simulation scenario names must be unique.',
    });
  }
});

function comparableValueType(
  type: z.infer<typeof procedureVariableSchema>['type'],
): 'string' | 'number' | 'boolean' {
  if (type === 'number') return 'number';
  if (type === 'boolean') return 'boolean';
  return 'string';
}

export const createProcedureRequestSchema = createProcedureConfigSchema;
export const procedureStatusSchema = z.enum([
  'running',
  'waiting_input',
  'waiting_confirmation',
  'waiting_approval',
  'waiting_external',
  'paused',
  'completed',
  'failed',
  'cancelled',
  'handed_off',
]);
export const procedureVerificationStatusSchema = z.enum([
  'not_started',
  'pending',
  'verified',
  'failed',
  'unknown',
]);

const procedureSimulationActualSchema = z.object({
  selected: z.boolean(),
  status: procedureStatusSchema.nullable(),
  actionIds: z.array(z.uuid()),
  verificationStatus: procedureVerificationStatusSchema,
  finalMessage: z.string(),
});

export const procedureSimulationReportSchema = z.object({
  version: z.number().int().positive(),
  passed: z.boolean(),
  cases: z.array(
    z.object({
      name: z.string(),
      passed: z.boolean(),
      failures: z.array(z.string()),
      actual: procedureSimulationActualSchema,
      baseline: procedureSimulationActualSchema.nullable(),
    }),
  ),
});

export const procedureDtoSchema = z.object({
  id: z.uuid(),
  botId: z.uuid(),
  name: procedureNameSchema,
  draftVersion: z.number().int().positive().nullable(),
  publishedVersion: z.number().int().positive().nullable(),
  enabled: z.boolean(),
  updatedAt: z.string(),
});

export const procedureDetailSchema = procedureDtoSchema.extend({
  draft: z
    .object({ version: z.number().int().positive(), config: createProcedureConfigSchema })
    .nullable(),
  versions: z.array(
    z.object({
      version: z.number().int().positive(),
      config: createProcedureConfigSchema,
      createdAt: z.string(),
    }),
  ),
});

export const procedureControlSchema = z.object({
  enabled: z.boolean(),
  updatedAt: z.string().nullable(),
});

export const procedureRunDtoSchema = z.object({
  id: z.uuid(),
  botId: z.uuid(),
  procedureId: z.uuid(),
  procedureName: procedureNameSchema,
  procedureVersion: z.number().int().positive(),
  conversationId: z.uuid(),
  currentStep: z.number().int().nonnegative(),
  stepType: procedureStepTypeSchema,
  variables: z.record(z.string(), procedureScalarSchema),
  status: procedureStatusSchema,
  verificationStatus: procedureVerificationStatusSchema,
  pendingActionRunId: z.uuid().nullable(),
  actionReceipt: z
    .object({
      actionId: z.uuid(),
      actionVersion: z.number().int().positive(),
      status: z.enum(['verified', 'unknown', 'failed']),
      evidenceSource: z.literal('readback'),
      upstreamStatus: z.number().int().min(100).max(599).nullable(),
      verifiedAt: z.iso.datetime().nullable(),
      result: z.record(z.string(), procedureScalarSchema),
    })
    .optional(),
  deadline: z.string(),
  nextDueAt: z.string().nullable(),
  retryCount: z.number().int().nonnegative(),
  retryBudget: z.number().int().nonnegative(),
  followUpEnabled: z.boolean(),
  outcome: z.string().nullable(),
  version: z.number().int().positive(),
  updatedAt: z.string(),
});

export type ProcedureVariable = z.infer<typeof procedureVariableSchema>;
export type ProcedureBinding = z.infer<typeof procedureBindingSchema>;
export type ProcedureStep = z.infer<typeof procedureStepSchema>;
export type ProcedureSimulationScenario = z.infer<typeof procedureSimulationScenarioSchema>;
export type ProcedureConfig = z.infer<typeof createProcedureConfigSchema>;
export type ProcedureStatus = z.infer<typeof procedureStatusSchema>;
export type ProcedureRunDto = z.infer<typeof procedureRunDtoSchema>;
export type ProcedureSimulationReport = z.infer<typeof procedureSimulationReportSchema>;
