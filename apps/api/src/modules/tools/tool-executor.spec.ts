// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';

import { botToolDtoSchema } from '@app/shared';

import { executeReadOnlyTool } from './tool-executor';

const customerTool = botToolDtoSchema.parse({
  id: '0193b502-331d-7b12-8af4-6322e278e3f1',
  botId: '0193b502-331d-7b12-8af4-6322e278e3f2',
  version: 1,
  hasAuth: false,
  name: 'lookup_order',
  description: 'Look up a customer order.',
  useWhen: 'Use for a verified customer order lookup.',
  neverUse: 'Never search other customers.',
  failureBehavior: 'Hand off if the order cannot be verified.',
  enabled: true,
  endpoint: 'https://shop.example/api/orders',
  inputs: [
    { name: 'orderId', description: 'Order id.', type: 'string', required: true, maxLength: 40 },
  ],
  query: [
    { source: 'input', parameter: 'order_id', input: 'orderId' },
    { source: 'identity', parameter: 'customer_id', field: 'externalId' },
  ],
  responseFields: [
    {
      path: 'order.status',
      name: 'status',
      description: 'Order status.',
      visibleToVisitor: true,
      classification: 'customer',
    },
  ],
  resourceOwner: { path: 'order.customer_id', identityField: 'externalId' },
  timeoutMs: 5_000,
  maxCalls: 1,
  testArguments: {},
  createdAt: '2026-12-03T00:00:00.000Z',
  updatedAt: '2026-12-03T00:00:00.000Z',
  testedAt: null,
});

describe('read-only customer tool execution', () => {
  it('rejects customer data before any request when the visitor is unverified', async () => {
    await expect(
      executeReadOnlyTool(customerTool, { orderId: 'order-9' }, new AbortController().signal),
    ).rejects.toMatchObject({ code: 'unauthorized' });
  });

  it('rejects customer tools whose owner check no longer matches the identity binding', async () => {
    const invalidTool = botToolDtoSchema.parse({
      ...customerTool,
      query: [{ source: 'identity', parameter: 'email', field: 'email' }],
    });
    await expect(
      executeReadOnlyTool(
        invalidTool,
        { orderId: 'order-9' },
        new AbortController().signal,
        false,
        null,
        false,
        { externalId: 'customer-42', email: 'customer@example.com' },
      ),
    ).rejects.toMatchObject({ code: 'validation_failed' });
  });
});
