// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';

import type { BotActionConfig } from '@app/shared';

import { AppError } from '../../common/errors';
import {
  actionVerificationResult,
  assertActionEligible,
  assertActionResourceOwner,
  buildActionBody,
  buildActionUrl,
  validateActionArguments,
} from './action-policy';

const config = {
  inputs: [
    {
      name: 'orderId',
      description: 'Order id.',
      type: 'string',
      required: true,
      maxLength: 80,
    },
    {
      name: 'amount',
      description: 'Amount.',
      type: 'number',
      required: true,
      minimum: 0,
      maximum: 100,
    },
  ],
  valueInput: 'amount',
  maxValue: 50,
  query: [
    { source: 'input', parameter: 'order_id', input: 'orderId' },
    { source: 'identity', parameter: 'customer_id', field: 'externalId' },
  ],
  body: [
    { path: 'refund.amount', binding: { source: 'input', input: 'amount' } },
    { path: 'refund.customer', binding: { source: 'identity', field: 'externalId' } },
  ],
  resourceOwner: { path: 'order.customer_id', identityField: 'externalId' },
  precondition: { eligiblePath: 'order.status', eligibleValue: 'paid' },
  verification: {
    resourceOwner: { path: 'order.customer_id', identityField: 'externalId' },
    statusPath: 'refund.status',
    succeededValues: ['complete'],
    notAppliedValues: ['not_started'],
    receiptFields: [{ path: 'refund.reference', name: 'reference' }],
  },
} as unknown as BotActionConfig;

const identity = { externalId: 'cust-7', email: 'owner@example.com' };

describe('controlled action policy', () => {
  it('validates model input and enforces a configured value cap', () => {
    expect(validateActionArguments(config, { orderId: 'ord-1', amount: 20 })).toEqual({
      orderId: 'ord-1',
      amount: 20,
    });
    expect(() => validateActionArguments(config, { orderId: 'ord-1', amount: 51 })).toThrow(
      AppError,
    );
    expect(() =>
      validateActionArguments(config, { orderId: 'ord-1', amount: 10, customerId: 'other' }),
    ).toThrow(AppError);
  });

  it('binds query and body values only from validated input and verified identity', () => {
    const input = { orderId: 'ord 1', amount: 20 };
    expect(
      buildActionUrl('https://api.example.com/refund', config.query, input, identity).href,
    ).toBe('https://api.example.com/refund?order_id=ord+1&customer_id=cust-7');
    expect(buildActionBody(config, input, identity)).toEqual({
      refund: { amount: 20, customer: 'cust-7' },
    });
    expect(() =>
      buildActionUrl('https://api.example.com/refund', config.query, input, {
        externalId: null,
        email: null,
      }),
    ).toThrow(AppError);
  });

  it('omits an optional body binding when the visitor does not supply it', () => {
    const optionalConfig: BotActionConfig = {
      ...config,
      inputs: [
        ...config.inputs,
        {
          name: 'note',
          description: 'Optional note.',
          type: 'string' as const,
          required: false,
          maxLength: 80,
        },
      ],
      body: [
        ...config.body,
        { path: 'refund.note', binding: { source: 'input' as const, input: 'note' } },
      ],
    };

    expect(buildActionBody(optionalConfig, { orderId: 'ord-1', amount: 20 }, identity)).toEqual({
      refund: { amount: 20, customer: 'cust-7' },
    });
    expect(
      buildActionBody(
        optionalConfig,
        { orderId: 'ord-1', amount: 20, note: 'Customer requested an afternoon delivery.' },
        identity,
      ),
    ).toEqual({
      refund: {
        amount: 20,
        customer: 'cust-7',
        note: 'Customer requested an afternoon delivery.',
      },
    });
  });

  it('fails closed for a foreign owner and ineligible resource', () => {
    expect(() => {
      assertActionResourceOwner(config, { order: { customer_id: 'cust-other' } }, identity);
    }).toThrow(AppError);
    expect(() => {
      assertActionEligible(config, { order: { status: 'shipped' } });
    }).toThrow(AppError);
  });

  it('classifies completion only from the independent read-back state', () => {
    const owner = { order: { customer_id: 'cust-7' } };
    expect(
      actionVerificationResult(
        config,
        { ...owner, refund: { status: 'complete', reference: 'R-12' } },
        identity,
      ),
    ).toEqual({ status: 'verified', result: { reference: 'R-12' } });
    expect(
      actionVerificationResult(config, { ...owner, refund: { status: 'not_started' } }, identity)
        .status,
    ).toBe('failed');
    expect(
      actionVerificationResult(config, { ...owner, refund: { status: 'pending' } }, identity)
        .status,
    ).toBe('unknown');
  });
});
