// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';

import { slackHandoffText, slackWebhookDisplayUrl } from './slack-webhook';

describe('Slack webhook helpers', () => {
  it('masks the incoming webhook path when displaying the destination', () => {
    expect(
      slackWebhookDisplayUrl('https://hooks.slack.com/services/T01234567/B01234567/secret-token'),
    ).toBe('https://hooks.slack.com/services/[hidden]');
  });

  it('formats a handoff with a workspace conversation link and a safe reason label', () => {
    expect(
      slackHandoffText(
        { reason: 'visitor_request' },
        '0190b000-0000-7000-8000-000000000044',
        '0190b000-0000-7000-8000-000000000043',
        new URL('https://support.example.com'),
      ),
    ).toBe(
      [
        'New AiLoom handoff requested',
        'Reason: Visitor requested a person',
        'Open conversation: https://support.example.com/w/0190b000-0000-7000-8000-000000000043/conversations/0190b000-0000-7000-8000-000000000044',
      ].join('\n'),
    );
  });

  it('does not include unknown or user supplied reason text', () => {
    expect(
      slackHandoffText(
        { reason: 'malicious <!here> https://evil.test' },
        '0190b000-0000-7000-8000-000000000044',
        '0190b000-0000-7000-8000-000000000043',
        new URL('https://support.example.com'),
      ),
    ).toContain('Reason: Reason not specified');
    expect(
      slackHandoffText(
        { reason: 'malicious <!here> https://evil.test' },
        '0190b000-0000-7000-8000-000000000044',
        '0190b000-0000-7000-8000-000000000043',
        new URL('https://support.example.com'),
      ),
    ).not.toContain('evil.test');
  });
});
