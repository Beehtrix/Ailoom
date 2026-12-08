// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';

import { conversationInboxQuerySchema, conversationTagsRequestSchema } from './conversations.js';

describe('conversation tags', () => {
  it('normalizes bounded tags and rejects duplicates or unsupported characters', () => {
    expect(conversationTagsRequestSchema.parse({ tags: [' Billing ', 'account-help'] })).toEqual({
      tags: ['billing', 'account-help'],
    });
    expect(conversationTagsRequestSchema.safeParse({ tags: ['billing', 'billing'] }).success).toBe(
      false,
    );
    expect(conversationTagsRequestSchema.safeParse({ tags: ['billing/support'] }).success).toBe(
      false,
    );
    expect(
      conversationTagsRequestSchema.safeParse({ tags: Array.from({ length: 21 }, () => 'billing') })
        .success,
    ).toBe(false);
  });

  it('accepts a normalized tag as an inbox filter and rejects malformed values', () => {
    expect(conversationInboxQuerySchema.safeParse({ tag: 'billing', limit: 25 }).success).toBe(
      true,
    );
    expect(conversationInboxQuerySchema.safeParse({ tag: 'Billing' }).success).toBe(false);
  });
});
