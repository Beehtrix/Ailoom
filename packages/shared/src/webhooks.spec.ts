// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';

import { createWebhookRequestSchema } from './webhooks.js';

describe('createWebhookRequestSchema', () => {
  it('defaults existing requests to signed webhooks', () => {
    expect(
      createWebhookRequestSchema.parse({
        url: 'https://example.com/events',
        events: ['message.created'],
      }).destination,
    ).toBe('signed');
  });

  it('accepts a Slack incoming webhook for handoff events only', () => {
    expect(
      createWebhookRequestSchema.safeParse({
        destination: 'slack',
        url: 'https://hooks.slack.com/services/T01234567/B01234567/secret-token',
        events: ['handoff.requested'],
      }).success,
    ).toBe(true);
  });

  it.each([
    'https://hooks.example.com/services/T01234567/B01234567/secret-token',
    'http://hooks.slack.com/services/T01234567/B01234567/secret-token',
    'https://hooks.slack.com.evil.test/services/T01234567/B01234567/secret-token',
    'https://hooks.slack.com/services/T01234567/B01234567/secret-token?other=1',
  ])('rejects an unsafe Slack endpoint: %s', (url) => {
    expect(
      createWebhookRequestSchema.safeParse({
        destination: 'slack',
        url,
        events: ['handoff.requested'],
      }).success,
    ).toBe(false);
  });

  it('rejects non-handoff events for Slack destinations', () => {
    expect(
      createWebhookRequestSchema.safeParse({
        destination: 'slack',
        url: 'https://hooks.slack.com/services/T01234567/B01234567/secret-token',
        events: ['message.created'],
      }).success,
    ).toBe(false);
  });
});
