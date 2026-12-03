// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';

import { botToolDtoSchema, createBotToolSchema } from '@app/shared';

import {
  assertToolResourceOwner,
  buildToolUrl,
  projectToolResponse,
  validateToolArguments,
} from './tool-policy';

const tool = botToolDtoSchema.parse({
  id: '0193b502-331d-7b12-8af4-6322e278e3f1',
  botId: '0193b502-331d-7b12-8af4-6322e278e3f2',
  version: 1,
  hasAuth: false,
  name: 'lookup_product',
  description: 'Check public availability.',
  useWhen: 'Use when asked about stock.',
  neverUse: 'Never use for supplier stock.',
  failureBehavior: 'If unavailable, say you could not check.',
  enabled: true,
  endpoint: 'https://shop.example/api/products',
  inputs: [
    {
      name: 'sku',
      description: 'Product SKU',
      type: 'string',
      required: true,
      maxLength: 30,
    },
  ],
  query: [
    { source: 'input', parameter: 'sku', input: 'sku' },
    { source: 'fixed', parameter: 'store', value: 'public' },
  ],
  responseFields: [
    {
      path: 'product.available',
      name: 'available',
      description: 'Stock availability.',
      visibleToVisitor: true,
    },
    {
      path: 'product.supplierCost',
      name: 'supplier_cost',
      description: 'Internal supplier cost.',
      visibleToVisitor: false,
    },
  ],
  timeoutMs: 5_000,
  maxCalls: 1,
  testArguments: {},
  createdAt: '2026-11-25T00:00:00.000Z',
  updatedAt: '2026-11-25T00:00:00.000Z',
  testedAt: null,
});

describe('tool policy', () => {
  it('accepts only configured model inputs and binds them to the fixed endpoint', () => {
    const url = buildToolUrl(tool, { sku: 'ABC 42' });
    expect(url.origin + url.pathname).toBe('https://shop.example/api/products');
    expect(url.searchParams.get('sku')).toBe('ABC 42');
    expect(url.searchParams.get('store')).toBe('public');
    expect(() =>
      validateToolArguments(tool, { sku: 'ABC', endpoint: 'https://evil.test' }),
    ).toThrow();
  });

  it('enforces input types and size constraints before producing a request', () => {
    expect(() => validateToolArguments(tool, { sku: 42 })).toThrow();
    expect(() => validateToolArguments(tool, { sku: 'x'.repeat(31) })).toThrow();
  });

  it('returns only explicitly selected visitor-visible response fields', () => {
    expect(
      projectToolResponse(tool, {
        product: { available: true, supplierCost: 9.5, internalNotes: 'hidden' },
        accessToken: 'secret',
      }),
    ).toEqual({ available: true });
  });

  it('binds customer queries to the verified subject and checks the returned resource owner', () => {
    const customerTool = botToolDtoSchema.parse({
      ...tool,
      query: [
        { source: 'input', parameter: 'order_id', input: 'sku' },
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
    });
    const identity = { externalId: 'customer-42', email: null };
    const url = buildToolUrl(customerTool, { sku: 'order-9' }, identity);
    expect(url.searchParams.get('customer_id')).toBe('customer-42');
    expect(() => buildToolUrl(customerTool, { sku: 'order-9' })).toThrow(
      expect.objectContaining({ code: 'unauthorized' }),
    );
    expect(() =>
      buildToolUrl(customerTool, { sku: 'order-9', customer_id: 'attacker-choice' }, identity),
    ).toThrow();

    expect(() => {
      assertToolResourceOwner(
        customerTool,
        { order: { customer_id: 'customer-42', status: 'shipped' } },
        identity,
      );
    }).not.toThrow();
    expect(() => {
      assertToolResourceOwner(
        customerTool,
        { order: { customer_id: 'customer-99', status: 'shipped' } },
        identity,
      );
    }).toThrow(expect.objectContaining({ code: 'unauthorized' }));
    expect(() => {
      assertToolResourceOwner(customerTool, { order: { status: 'shipped' } }, identity);
    }).toThrow(expect.objectContaining({ code: 'unauthorized' }));
  });

  it('refuses customer data definitions without a matching owner check', () => {
    const definition = {
      ...tool,
      transport: 'http',
      query: [{ source: 'identity', parameter: 'customer_id', field: 'externalId' }],
      responseFields: [
        {
          path: 'account.balance',
          name: 'balance',
          description: 'Account balance.',
          visibleToVisitor: true,
          classification: 'customer',
        },
      ],
    };

    expect(createBotToolSchema.safeParse(definition).success).toBe(false);
    expect(
      createBotToolSchema.safeParse({
        ...definition,
        resourceOwner: { path: 'account.customer_id', identityField: 'externalId' },
      }).success,
    ).toBe(true);
    expect(
      createBotToolSchema.safeParse({
        ...definition,
        resourceOwner: { path: 'account.email', identityField: 'email' },
      }).success,
    ).toBe(false);
  });
});
