// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';

import {
  createBotActionSchema,
  createBotActionRequestSchema,
  updateBotActionRequestSchema,
} from './actions.js';

const action = {
  name: 'update_order_address',
  description: 'Change the shipping address for an eligible order.',
  endpoint: 'https://api.example.com/orders/update',
  method: 'PATCH',
  authHeaderName: 'Authorization',
  inputs: [
    {
      name: 'orderId',
      description: 'Order identifier.',
      type: 'string',
      required: true,
      maxLength: 80,
    },
    {
      name: 'address',
      description: 'New shipping address.',
      type: 'string',
      required: true,
      maxLength: 300,
    },
  ],
  query: [
    { source: 'input', parameter: 'order_id', input: 'orderId' },
    { source: 'identity', parameter: 'customer_id', field: 'externalId' },
  ],
  body: [{ path: 'shipping.address', binding: { source: 'input', input: 'address' } }],
  resourceOwner: { path: 'order.customer_id', identityField: 'externalId' },
  precondition: {
    endpoint: 'https://api.example.com/orders/eligibility',
    query: [{ source: 'input', parameter: 'order_id', input: 'orderId' }],
    resourceOwner: { path: 'order.customer_id', identityField: 'externalId' },
    eligiblePath: 'order.fulfillment_status',
    eligibleValue: 'unfulfilled',
  },
  verification: {
    endpoint: 'https://api.example.com/orders/status',
    query: [{ source: 'input', parameter: 'order_id', input: 'orderId' }],
    resourceOwner: { path: 'order.customer_id', identityField: 'externalId' },
    statusPath: 'order.status',
    succeededValues: ['address_updated'],
    notAppliedValues: ['unfulfilled'],
    receiptFields: [{ path: 'order.reference', name: 'order_reference' }],
  },
  riskTier: 'low',
  callsPerHour: 5,
  timeoutMs: 5_000,
};

describe('controlled action schema', () => {
  it('accepts a fixed write definition with owner checks and independent read-back', () => {
    expect(createBotActionSchema.safeParse(action).success).toBe(true);
    expect(
      createBotActionRequestSchema.safeParse({ ...action, authToken: 'sandbox-token' }).success,
    ).toBe(true);
  });

  it('allows HTTP only when the action is pinned to a private connection', () => {
    const internal = {
      ...action,
      endpoint: 'http://support-api.internal:8080/orders/update',
      privateConnectionId: '0190b000-0000-7000-8000-000000000005',
      precondition: {
        ...action.precondition,
        endpoint: 'http://support-api.internal:8080/orders/eligibility',
      },
      verification: {
        ...action.verification,
        endpoint: 'http://support-api.internal:8080/orders/status',
      },
    };
    expect(createBotActionSchema.safeParse(internal).success).toBe(true);
    expect(
      createBotActionSchema.safeParse({ ...internal, privateConnectionId: null }).success,
    ).toBe(false);
    expect(
      createBotActionSchema.safeParse({
        ...internal,
        endpoint: 'http://user:password@support-api.internal:8080/orders/update',
      }).success,
    ).toBe(false);
  });

  it('requires an agent approval for high-risk actions and confirmation for irreversible ones', () => {
    expect(createBotActionSchema.safeParse({ ...action, riskTier: 'high' }).success).toBe(false);
    expect(
      createBotActionSchema.safeParse({
        ...action,
        riskTier: 'irreversible',
        requiresAgentApproval: true,
      }).success,
    ).toBe(false);
    expect(
      createBotActionSchema.safeParse({
        ...action,
        riskTier: 'irreversible',
        requiresAgentApproval: true,
        requiresCustomerConfirmation: true,
      }).success,
    ).toBe(true);
  });

  it('rejects cross-origin read checks and mismatched or absent identity bindings', () => {
    expect(
      createBotActionSchema.safeParse({
        ...action,
        verification: {
          ...action.verification,
          endpoint: 'https://other.example.com/orders/status',
        },
      }).success,
    ).toBe(false);
    expect(
      createBotActionSchema.safeParse({
        ...action,
        query: [{ source: 'identity', parameter: 'email', field: 'email' }],
      }).success,
    ).toBe(false);
    expect(
      createBotActionSchema.safeParse({
        ...action,
        query: [{ source: 'input', parameter: 'customer_id', input: 'customerId' }],
      }).success,
    ).toBe(false);
  });

  it('rejects unknown input bindings and value caps on nonnumeric inputs', () => {
    expect(
      createBotActionSchema.safeParse({
        ...action,
        body: [{ path: 'shipping.address', binding: { source: 'input', input: 'other' } }],
      }).success,
    ).toBe(false);
    expect(
      createBotActionSchema.safeParse({ ...action, valueInput: 'address', maxValue: 100 }).success,
    ).toBe(false);
  });

  it('rejects managed headers, prototype paths, duplicate query keys, and overlapping body paths', () => {
    expect(createBotActionSchema.safeParse({ ...action, authHeaderName: 'Host' }).success).toBe(
      false,
    );
    expect(
      createBotActionSchema.safeParse({ ...action, authHeaderName: 'Idempotency-Key' }).success,
    ).toBe(false);
    expect(
      createBotActionSchema.safeParse({ ...action, authHeaderName: 'X-Forwarded-For' }).success,
    ).toBe(false);
    expect(
      createBotActionSchema.safeParse({
        ...action,
        resourceOwner: { path: 'order.__proto__.customer_id', identityField: 'externalId' },
      }).success,
    ).toBe(false);
    expect(
      createBotActionSchema.safeParse({
        ...action,
        query: [
          { source: 'input', parameter: 'order_id', input: 'orderId' },
          { source: 'identity', parameter: 'order_id', field: 'externalId' },
        ],
      }).success,
    ).toBe(false);
    expect(
      createBotActionSchema.safeParse({
        ...action,
        body: [
          { path: 'shipping', binding: { source: 'fixed', value: 'fixed' } },
          { path: 'shipping.address', binding: { source: 'input', input: 'address' } },
        ],
      }).success,
    ).toBe(false);
  });

  it('applies risk requirements to API request definitions too', () => {
    expect(
      createBotActionRequestSchema.safeParse({
        ...action,
        riskTier: 'high',
        authToken: 'sandbox-token',
      }).success,
    ).toBe(false);
  });

  it('keeps action update patches sparse instead of applying creation defaults', () => {
    expect(updateBotActionRequestSchema.parse({ enabled: true })).toEqual({ enabled: true });
  });
});
