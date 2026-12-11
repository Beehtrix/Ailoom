// SPDX-License-Identifier: MIT
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { WidgetConfig } from '@app/shared';

import { mountApp } from './app';
import type { WidgetClient } from './transport/client';

const config: WidgetConfig = {
  displayName: 'Support',
  themeColor: '#c7f36b',
  textColor: '#202820',
  avatarUrl: null,
  position: 'right',
  welcomeMessage: 'Hi! How can I help?',
  privacyUrl: null,
  handoffEnabled: false,
  allowAttachments: false,
  feedbackEnabled: true,
  csatEnabled: true,
  requireChallenge: false,
  interactions: { cards: [], quickReplies: [], form: null },
};

const rateConversation =
  vi.fn<(conversationId: string, score: number, comment?: string) => Promise<void>>();

const client = {
  challenge: vi.fn(() => Promise.resolve(null)),
  session: vi.fn(() => Promise.resolve()),
  config: vi.fn(() => Promise.resolve(config)),
  currentConversation: vi.fn(() =>
    Promise.resolve({ id: 'conversation-1', status: 'closed' as const, messages: [] }),
  ),
  rateConversation,
  listUploads: vi.fn(() => Promise.resolve([])),
  deleteUpload: vi.fn(() => Promise.resolve()),
  downloadUpload: vi.fn(() => Promise.resolve(new Blob())),
  identify: vi.fn(() => Promise.resolve()),
  requestIdentityCode: vi.fn(() => Promise.resolve()),
} as unknown as WidgetClient;

vi.mock('./transport/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./transport/client')>();
  return { ...actual, createClient: () => client };
});

vi.mock('./transport/stream', () => ({
  subscribeConversation: () => () => undefined,
}));

let host: HTMLElement;
let shadowRoot: ShadowRoot;

async function settle(): Promise<void> {
  for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setTimeout(resolve, 25));
}

function query(selector: string): HTMLElement {
  const element = shadowRoot.querySelector<HTMLElement>(selector);
  if (element === null) throw new Error(`${selector} is missing`);
  return element;
}

beforeEach(async () => {
  rateConversation.mockReset();
  host = document.createElement('div');
  document.body.replaceChildren(host);
  shadowRoot = host.attachShadow({ mode: 'open' });
  const handle = await mountApp(shadowRoot, {
    publicKey: 'pk_test',
    position: 'right',
    locale: 'en',
    origin: 'https://example.test',
    startOpen: true,
  });
  await settle();
  handle.open();
  await settle();
});

afterEach(() => {
  document.body.replaceChildren();
});

describe('rating the conversation from the mounted app', () => {
  it('keeps the score and comment after a rejected save, then thanks the visitor on retry', async () => {
    expect(shadowRoot.querySelector('.ailoom-rating')).not.toBeNull();
    expect(rateConversation).not.toHaveBeenCalled();

    query('[data-rating="4"]').click();
    await settle();
    const comment = query('textarea') as HTMLTextAreaElement;
    comment.value = 'Helpful, but slow';
    comment.dispatchEvent(new Event('input', { bubbles: true }));
    await settle();

    rateConversation.mockRejectedValueOnce(new Error('network down'));
    query('[data-primary="true"]').click();
    await settle();

    expect(rateConversation).toHaveBeenCalledWith('conversation-1', 4, 'Helpful, but slow');
    const alert = query('[role="alert"]');
    expect(alert.textContent).toContain('Your rating was not saved. Try again.');
    expect(query('[data-rating="4"]').getAttribute('aria-pressed')).toBe('true');
    expect((query('textarea') as HTMLTextAreaElement).value).toBe('Helpful, but slow');

    rateConversation.mockResolvedValueOnce(undefined);
    query('[data-primary="true"]').click();
    await settle();

    expect(rateConversation).toHaveBeenCalledTimes(2);
    expect(rateConversation).toHaveBeenLastCalledWith('conversation-1', 4, 'Helpful, but slow');
    expect(shadowRoot.querySelector('[role="alert"]')).toBeNull();
    expect(shadowRoot.querySelector('.ailoom-rating')?.textContent).toContain(
      'Thanks for your feedback.',
    );
  });
});
