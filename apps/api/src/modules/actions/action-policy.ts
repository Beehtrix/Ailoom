// SPDX-License-Identifier: AGPL-3.0-only
import type { BotActionConfig } from '@app/shared';

import { AppError } from '../../common/errors';
import { validateToolArguments } from '../tools/tool-policy';

export interface ActionIdentity {
  externalId: string | null;
  email: string | null;
}

const forbiddenKeys = new Set(['__proto__', 'prototype', 'constructor']);

function readPath(value: unknown, path: string): unknown {
  let current = value;
  for (const part of path.split('.')) {
    if (current === null || typeof current !== 'object' || forbiddenKeys.has(part)) {
      return undefined;
    }
    current = (current as Record<string, unknown>)[part];
  }
  return current;
}

function scalarString(value: string | number | boolean): string {
  return typeof value === 'boolean' ? (value ? 'true' : 'false') : String(value);
}

export function validateActionArguments(
  config: BotActionConfig,
  raw: unknown,
): Record<string, unknown> {
  const input = validateToolArguments({ inputs: config.inputs }, raw);
  if (config.valueInput !== null && config.maxValue !== null) {
    const value = input[config.valueInput];
    if (typeof value !== 'number' || value > config.maxValue) {
      throw new AppError('validation_failed');
    }
  }
  return input;
}

export function buildActionUrl(
  endpoint: string,
  bindings: BotActionConfig['query'],
  input: Record<string, unknown>,
  identity: ActionIdentity,
): URL {
  const target = new URL(endpoint);
  for (const binding of bindings) {
    let value: unknown;
    if (binding.source === 'input') value = input[binding.input];
    else if (binding.source === 'fixed') value = binding.value;
    else {
      value = identity[binding.field];
      if (value === null) throw new AppError('unauthorized');
    }
    if (value !== undefined) {
      if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') {
        throw new AppError('validation_failed');
      }
      target.searchParams.set(binding.parameter, scalarString(value));
    }
  }
  return target;
}

export function buildActionBody(
  config: BotActionConfig,
  input: Record<string, unknown>,
  identity: ActionIdentity,
): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  for (const { path, binding } of config.body) {
    const value =
      binding.source === 'input'
        ? input[binding.input]
        : binding.source === 'fixed'
          ? binding.value
          : identity[binding.field];
    if (value === undefined) {
      const optionalInput =
        binding.source === 'input' &&
        config.inputs.some((field) => field.name === binding.input && !field.required);
      if (optionalInput) continue;
      throw new AppError('validation_failed');
    }
    if (value === null) throw new AppError('unauthorized');

    const parts = path.split('.');
    let parent = body;
    for (const part of parts.slice(0, -1)) {
      const child = parent[part];
      if (child === undefined) {
        parent[part] = {};
      } else if (child === null || typeof child !== 'object' || Array.isArray(child)) {
        throw new AppError('validation_failed');
      }
      parent = parent[part] as Record<string, unknown>;
    }
    const key = parts.at(-1);
    if (key === undefined || forbiddenKeys.has(key)) throw new AppError('validation_failed');
    parent[key] = value;
  }
  return body;
}

export function assertActionResourceOwner(
  config: BotActionConfig,
  response: unknown,
  identity: ActionIdentity,
): void {
  assertResourceOwner(config.resourceOwner, response, identity);
}

export function assertResourceOwner(
  owner: { path: string; identityField: 'externalId' | 'email' },
  response: unknown,
  identity: ActionIdentity,
): void {
  const expected = identity[owner.identityField];
  const actual = readPath(response, owner.path);
  if (expected === null || typeof actual !== 'string' || actual !== expected) {
    throw new AppError('unauthorized');
  }
}

export function assertActionEligible(config: BotActionConfig, response: unknown): void {
  if (readPath(response, config.precondition.eligiblePath) !== config.precondition.eligibleValue) {
    throw new AppError('conflict');
  }
}

export function actionVerificationResult(
  config: BotActionConfig,
  response: unknown,
  identity: ActionIdentity,
): {
  status: 'verified' | 'failed' | 'unknown';
  result: Record<string, string | number | boolean>;
} {
  assertResourceOwner(config.verification.resourceOwner, response, identity);
  const upstreamState = readPath(response, config.verification.statusPath);
  const result: Record<string, string | number | boolean> = {};
  for (const field of config.verification.receiptFields) {
    const value = readPath(response, field.path);
    if (
      typeof value === 'string' ||
      typeof value === 'boolean' ||
      (typeof value === 'number' && Number.isFinite(value))
    ) {
      result[field.name] = value;
    }
  }
  if (
    typeof upstreamState === 'string' &&
    config.verification.succeededValues.includes(upstreamState)
  ) {
    return { status: 'verified', result };
  }
  if (
    typeof upstreamState === 'string' &&
    config.verification.notAppliedValues.includes(upstreamState)
  ) {
    return { status: 'failed', result };
  }
  return { status: 'unknown', result };
}
