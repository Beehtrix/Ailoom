// SPDX-License-Identifier: MIT
import { z } from 'zod';

import { botToolInputFieldSchema, botToolQueryBindingSchema } from './tools.js';

const actionPathSchema = z
  .string()
  .min(1)
  .max(160)
  .refine((path) =>
    path
      .split('.')
      .every(
        (part) =>
          /^[a-zA-Z][a-zA-Z0-9_]*$/.test(part) &&
          !['__proto__', 'prototype', 'constructor'].includes(part),
      ),
  );
const scalarSchema = z.union([z.string().max(500), z.number(), z.boolean()]);
const managedActionAuthHeaders = new Set([
  'accept',
  'connection',
  'content-length',
  'content-type',
  'cookie',
  'forwarded',
  'host',
  'idempotency-key',
  'keep-alive',
  'proxy-authorization',
  'set-cookie',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
  'user-agent',
]);

export const actionRiskTiers = ['low', 'medium', 'high', 'irreversible'] as const;

export const actionBodyBindingSchema = z.discriminatedUnion('source', [
  z.object({ source: z.literal('input'), input: z.string().regex(/^[a-z][a-zA-Z0-9_]{0,39}$/) }),
  z.object({ source: z.literal('fixed'), value: scalarSchema }),
  z.object({ source: z.literal('identity'), field: z.enum(['externalId', 'email']) }),
]);

export const actionBodyFieldSchema = z.object({
  path: actionPathSchema,
  binding: actionBodyBindingSchema,
});

export const actionResourceOwnerSchema = z.object({
  path: actionPathSchema,
  identityField: z.enum(['externalId', 'email']),
});

const actionEndpointSchema = z
  .url({ protocol: /^https?$/ })
  .max(2_000)
  .refine((value) => {
    const url = new URL(value);
    return url.username === '' && url.password === '' && url.hash === '';
  }, 'Endpoints cannot contain credentials or fragments.');

export const actionPreconditionSchema = z.object({
  endpoint: actionEndpointSchema,
  query: z.array(botToolQueryBindingSchema).max(30),
  resourceOwner: actionResourceOwnerSchema,
  eligiblePath: actionPathSchema,
  eligibleValue: scalarSchema,
});

export const actionVerificationSchema = z.object({
  endpoint: actionEndpointSchema,
  query: z.array(botToolQueryBindingSchema).max(30),
  resourceOwner: actionResourceOwnerSchema,
  statusPath: actionPathSchema,
  succeededValues: z.array(z.string().max(100)).min(1).max(10),
  notAppliedValues: z.array(z.string().max(100)).max(10),
  receiptFields: z
    .array(
      z.object({
        path: actionPathSchema,
        name: z.string().regex(/^[a-z][a-zA-Z0-9_]{0,39}$/),
      }),
    )
    .max(20),
});

/** An allowlisted write operation with a fixed endpoint, owner check and independent read-back. */
const botActionConfigSchema = z.object({
  name: z.string().regex(/^[a-z][a-zA-Z0-9_]{0,39}$/),
  description: z.string().trim().min(1).max(300),
  enabled: z.boolean().default(false),
  endpoint: actionEndpointSchema,
  /** Routes fixed-origin calls through one workspace-managed private egress connector. */
  privateConnectionId: z.uuid().nullable().default(null),
  method: z.enum(['POST', 'PUT', 'PATCH', 'DELETE']),
  authHeaderName: z
    .string()
    .regex(/^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,64}$/)
    .refine((name) => {
      const normalized = name.toLowerCase();
      return (
        !managedActionAuthHeaders.has(normalized) &&
        normalized !== 'origin' &&
        normalized !== 'referer' &&
        !normalized.startsWith('proxy-') &&
        !normalized.startsWith('sec-') &&
        !normalized.startsWith('x-forwarded-')
      );
    }, 'This header is managed by the platform.')
    .nullable()
    .default(null),
  inputs: z.array(botToolInputFieldSchema).max(20),
  query: z.array(botToolQueryBindingSchema).max(30),
  body: z.array(actionBodyFieldSchema).max(30),
  resourceOwner: actionResourceOwnerSchema,
  precondition: actionPreconditionSchema,
  verification: actionVerificationSchema,
  riskTier: z.enum(actionRiskTiers),
  requiresCustomerConfirmation: z.boolean().default(false),
  requiresAgentApproval: z.boolean().default(false),
  callsPerHour: z.number().int().min(1).max(60).default(5),
  valueInput: z
    .string()
    .regex(/^[a-z][a-zA-Z0-9_]{0,39}$/)
    .nullable()
    .default(null),
  maxValue: z.number().positive().nullable().default(null),
  timeoutMs: z.number().int().min(500).max(10_000).default(5_000),
});

function endpointOrigin(value: string): string | null {
  try {
    const url = new URL(value);
    if (url.username !== '' || url.password !== '' || url.hash !== '') return null;
    return url.origin;
  } catch {
    return null;
  }
}

function inputNames(config: z.infer<typeof botActionConfigSchema>): Set<string> {
  return new Set(config.inputs.map((field) => field.name));
}

function bindingUsesIdentity(
  bindings: { source: string; field?: 'externalId' | 'email' }[],
  field: 'externalId' | 'email',
): boolean {
  return bindings.some((binding) => binding.source === 'identity' && binding.field === field);
}

export const createBotActionSchema = botActionConfigSchema.superRefine((config, ctx) => {
  const names = inputNames(config);
  const duplicateInput = config.inputs.find(
    (input, index) => config.inputs.findIndex((other) => other.name === input.name) !== index,
  );
  if (duplicateInput !== undefined) {
    ctx.addIssue({
      code: 'custom',
      path: ['inputs'],
      message: `Input names must be unique: ${duplicateInput.name}.`,
    });
  }
  const bodyPaths = config.body.map((field) => field.path);
  const bodyPathOverlap = bodyPaths.some((path, index) =>
    bodyPaths.some(
      (other, otherIndex) =>
        otherIndex !== index && (path.startsWith(other + '.') || other.startsWith(path + '.')),
    ),
  );
  if (new Set(bodyPaths).size !== bodyPaths.length || bodyPathOverlap) {
    ctx.addIssue({
      code: 'custom',
      path: ['body'],
      message: 'Each body path may be bound only once.',
    });
  }
  const duplicateQueryParameters = config.query.some(
    (binding, index) =>
      config.query.findIndex((other) => other.parameter === binding.parameter) !== index,
  );
  if (duplicateQueryParameters) {
    ctx.addIssue({
      code: 'custom',
      path: ['query'],
      message: 'Each query parameter may be bound only once.',
    });
  }
  const origins = [
    endpointOrigin(config.endpoint),
    endpointOrigin(config.precondition.endpoint),
    endpointOrigin(config.verification.endpoint),
  ];
  if (origins.some((origin) => origin === null) || new Set(origins).size !== 1) {
    ctx.addIssue({
      code: 'custom',
      path: ['endpoint'],
      message: 'The action and its read checks must use one fixed origin.',
    });
  }
  if (
    config.privateConnectionId === null &&
    [config.endpoint, config.precondition.endpoint, config.verification.endpoint].some(
      (endpoint) => new URL(endpoint).protocol !== 'https:',
    )
  ) {
    ctx.addIssue({
      code: 'custom',
      path: ['privateConnectionId'],
      message: 'HTTP endpoints require a private egress connection.',
    });
  }

  const identityField = config.resourceOwner.identityField;
  const queryAndBodyBindings = [...config.query, ...config.body.map(({ binding }) => binding)];
  if (
    config.precondition.resourceOwner.identityField !== identityField ||
    config.verification.resourceOwner.identityField !== identityField ||
    !bindingUsesIdentity(queryAndBodyBindings, identityField)
  ) {
    ctx.addIssue({
      code: 'custom',
      path: ['resourceOwner'],
      message: 'The write, eligibility check and read-back must bind to the same verified owner.',
    });
  }

  const bindings = [...config.query, ...config.precondition.query, ...config.verification.query];
  for (const [index, binding] of bindings.entries()) {
    if (binding.source === 'input' && !names.has(binding.input)) {
      ctx.addIssue({
        code: 'custom',
        path: ['query', index],
        message: `Unknown input field: ${binding.input}.`,
      });
    }
  }
  for (const [index, field] of config.body.entries()) {
    if (field.binding.source === 'input' && !names.has(field.binding.input)) {
      ctx.addIssue({
        code: 'custom',
        path: ['body', index, 'binding'],
        message: `Unknown input field: ${field.binding.input}.`,
      });
    }
  }

  if (
    (config.riskTier === 'high' || config.riskTier === 'irreversible') &&
    !config.requiresAgentApproval
  ) {
    ctx.addIssue({
      code: 'custom',
      path: ['requiresAgentApproval'],
      message: 'High-risk and irreversible actions require agent approval.',
    });
  }
  if (config.riskTier === 'irreversible' && !config.requiresCustomerConfirmation) {
    ctx.addIssue({
      code: 'custom',
      path: ['requiresCustomerConfirmation'],
      message: 'Irreversible actions require explicit customer confirmation.',
    });
  }
  if ((config.valueInput === null) !== (config.maxValue === null)) {
    ctx.addIssue({
      code: 'custom',
      path: ['maxValue'],
      message: 'Configure both a numeric input and its maximum value, or neither.',
    });
  }
  if (config.valueInput !== null) {
    const field = config.inputs.find((input) => input.name === config.valueInput);
    if (field?.type !== 'number') {
      ctx.addIssue({
        code: 'custom',
        path: ['valueInput'],
        message: 'The value cap must refer to a numeric input.',
      });
    }
  }
});

export const createBotActionRequestSchema = createBotActionSchema.extend({
  authToken: z.string().min(1).max(8_192).optional(),
});

export const testBotActionRequestSchema = z.object({
  arguments: z.record(z.string(), z.unknown()),
  identity: z.object({
    externalId: z.string().min(1).max(200).nullable(),
    email: z.email().max(254).nullable(),
  }),
  authToken: z.string().min(1).max(8_192).optional(),
});

export const workspaceActionControlSchema = z.object({
  enabled: z.boolean(),
  updatedAt: z.iso.datetime().nullable(),
});

export const botActionDtoSchema = botActionConfigSchema.extend({
  id: z.uuid(),
  botId: z.uuid(),
  version: z.number().int().positive(),
  hasAuth: z.boolean(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  testedAt: z.iso.datetime().nullable(),
});

// Updates are merged with the stored version and validated as a full definition by the API.
// Omit and re-add defaulted properties without their defaults so a sparse patch preserves
// the stored value instead of resetting it to the create-time default.
export const updateBotActionSchema = botActionConfigSchema
  .omit({
    enabled: true,
    privateConnectionId: true,
    authHeaderName: true,
    requiresCustomerConfirmation: true,
    requiresAgentApproval: true,
    callsPerHour: true,
    valueInput: true,
    maxValue: true,
    timeoutMs: true,
  })
  .partial()
  .extend({
    enabled: botActionConfigSchema.shape.enabled.unwrap().optional(),
    privateConnectionId: botActionConfigSchema.shape.privateConnectionId.unwrap().optional(),
    authHeaderName: botActionConfigSchema.shape.authHeaderName.unwrap().optional(),
    requiresCustomerConfirmation: botActionConfigSchema.shape.requiresCustomerConfirmation
      .unwrap()
      .optional(),
    requiresAgentApproval: botActionConfigSchema.shape.requiresAgentApproval.unwrap().optional(),
    callsPerHour: botActionConfigSchema.shape.callsPerHour.unwrap().optional(),
    valueInput: botActionConfigSchema.shape.valueInput.unwrap().optional(),
    maxValue: botActionConfigSchema.shape.maxValue.unwrap().optional(),
    timeoutMs: botActionConfigSchema.shape.timeoutMs.unwrap().optional(),
  });
export const updateBotActionRequestSchema = updateBotActionSchema.extend({
  authToken: z.string().min(1).max(8_192).nullable().optional(),
});

export const botActionRunStatusSchema = z.enum([
  'pending_confirmation',
  'pending_approval',
  'ready',
  'running',
  'verified',
  'unknown',
  'failed',
  'rejected',
  'cancelled',
]);

export const botActionReceiptSchema = z.object({
  id: z.uuid(),
  actionId: z.uuid(),
  actionVersion: z.number().int().positive(),
  status: z.enum(['verified', 'unknown', 'failed']),
  idempotencyKey: z.string().min(1).max(200),
  evidenceSource: z.literal('readback'),
  upstreamStatus: z.number().int().min(100).max(599).nullable(),
  verifiedAt: z.iso.datetime().nullable(),
  result: z.record(z.string(), scalarSchema),
  createdAt: z.iso.datetime(),
});

export const botActionRunDtoSchema = z.object({
  id: z.uuid(),
  actionId: z.uuid(),
  actionVersion: z.number().int().positive(),
  conversationId: z.uuid().nullable(),
  status: botActionRunStatusSchema,
  confirmationExpiresAt: z.iso.datetime().nullable(),
  approvalExpiresAt: z.iso.datetime().nullable(),
  receipt: botActionReceiptSchema.optional(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});

export type BotActionConfig = z.infer<typeof botActionConfigSchema>;
export type BotActionDto = z.infer<typeof botActionDtoSchema>;
export type CreateBotActionRequest = z.infer<typeof createBotActionRequestSchema>;
export type TestBotActionRequest = z.infer<typeof testBotActionRequestSchema>;
export type UpdateBotActionRequest = z.infer<typeof updateBotActionRequestSchema>;
export type BotActionRunStatus = z.infer<typeof botActionRunStatusSchema>;
export type BotActionReceipt = z.infer<typeof botActionReceiptSchema>;
export type BotActionRunDto = z.infer<typeof botActionRunDtoSchema>;
export type WorkspaceActionControl = z.infer<typeof workspaceActionControlSchema>;
