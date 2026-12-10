// SPDX-License-Identifier: MIT
import { render } from 'preact';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { RatingPrompt } from './rating-prompt';

let container: HTMLElement;

async function settle(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 25));
}

beforeEach(() => {
  container = document.createElement('div');
  document.body.replaceChildren(container);
});

afterEach(() => {
  render(null, container);
});

describe('RatingPrompt', () => {
  it('offers five labelled scores and submits an optional comment', async () => {
    const onSubmit = vi.fn();
    render(<RatingPrompt submitted={false} onSubmit={onSubmit} onDismiss={vi.fn()} />, container);

    const scores = [...container.querySelectorAll<HTMLButtonElement>('[data-rating]')];
    expect(scores).toHaveLength(5);
    expect(scores.map((button) => button.getAttribute('aria-label'))).toEqual([
      'Rate 1 out of 5',
      'Rate 2 out of 5',
      'Rate 3 out of 5',
      'Rate 4 out of 5',
      'Rate 5 out of 5',
    ]);
    scores[4]?.click();
    await settle();
    expect(scores[4]?.getAttribute('aria-pressed')).toBe('true');
    const comment = container.querySelector<HTMLTextAreaElement>('textarea');
    if (comment === null) throw new Error('rating comment field is missing');
    const submit = container.querySelector<HTMLButtonElement>('[data-primary="true"]');
    expect(submit?.disabled).toBe(false);
    comment.value = 'Fast and helpful';
    comment.dispatchEvent(new Event('input', { bubbles: true }));
    await settle();
    submit?.click();

    expect(onSubmit).toHaveBeenCalledWith(5, 'Fast and helpful');
  });

  it('announces a failed submission and keeps the score and comment for a retry', async () => {
    const onSubmit = vi.fn();
    render(<RatingPrompt submitted={false} onSubmit={onSubmit} onDismiss={vi.fn()} />, container);

    const scores = [...container.querySelectorAll<HTMLButtonElement>('[data-rating]')];
    scores[2]?.click();
    await settle();
    const comment = container.querySelector<HTMLTextAreaElement>('textarea');
    if (comment === null) throw new Error('rating comment field is missing');
    comment.value = 'Slow but fixed it';
    comment.dispatchEvent(new Event('input', { bubbles: true }));
    await settle();
    container.querySelector<HTMLButtonElement>('[data-primary="true"]')?.click();
    expect(onSubmit).toHaveBeenCalledWith(3, 'Slow but fixed it');

    render(
      <RatingPrompt submitted={false} failed onSubmit={onSubmit} onDismiss={vi.fn()} />,
      container,
    );
    await settle();

    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      'We could not save your rating. Please try again.',
    );
    expect(container.querySelector('[data-rating="3"]')?.getAttribute('aria-pressed')).toBe('true');
    expect(container.querySelector<HTMLTextAreaElement>('textarea')?.value).toBe(
      'Slow but fixed it',
    );
    const retry = container.querySelector<HTMLButtonElement>('[data-primary="true"]');
    expect(retry?.textContent).toBe('Try again');
    retry?.click();

    expect(onSubmit).toHaveBeenCalledTimes(2);
    expect(onSubmit).toHaveBeenLastCalledWith(3, 'Slow but fixed it');
  });

  it('clears the failure message once the retry succeeds', async () => {
    const onSubmit = vi.fn();
    render(
      <RatingPrompt submitted={false} failed onSubmit={onSubmit} onDismiss={vi.fn()} />,
      container,
    );
    expect(container.querySelector('[role="alert"]')).not.toBeNull();

    render(<RatingPrompt submitted onSubmit={onSubmit} onDismiss={vi.fn()} />, container);
    await settle();

    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(container.textContent).toContain('Thanks for your feedback.');
  });

  it('shows a thank-you after a successful submission and can be dismissed', () => {
    const onDismiss = vi.fn();
    render(<RatingPrompt submitted onSubmit={vi.fn()} onDismiss={onDismiss} />, container);
    expect(container.textContent).toContain('Thanks for your feedback.');

    container.querySelector<HTMLButtonElement>('[data-dismiss]')?.click();
    expect(onDismiss).toHaveBeenCalledOnce();
  });
});
