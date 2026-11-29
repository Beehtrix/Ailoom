// SPDX-License-Identifier: MIT
import { t } from '../i18n';
import type { UiMessage } from '../state';

export interface FeedbackProps {
  message: UiMessage;
  onRate: (messageId: string, rating: 1 | -1) => void;
}

/** Two thumbs with `aria-pressed`, so a screen reader announces the current rating. */
export function Feedback({ message, onRate }: FeedbackProps) {
  return (
    <div class="ailoom-feedback">
      <button
        type="button"
        aria-label={t('helpful')}
        aria-pressed={message.feedback === 1}
        onClick={() => {
          onRate(message.id, 1);
        }}
      >
        <svg
          aria-hidden="true"
          width="16"
          height="16"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="1.6"
          stroke-linecap="round"
          stroke-linejoin="round"
        >
          <path d="M7 10v11H3V10h4Zm0 1 5-8c3 0 2 4 1 7h6a2 2 0 0 1 2 2l-2 7a2 2 0 0 1-2 2H7" />
        </svg>
      </button>
      <button
        type="button"
        aria-label={t('notHelpful')}
        aria-pressed={message.feedback === -1}
        onClick={() => {
          onRate(message.id, -1);
        }}
      >
        <svg
          aria-hidden="true"
          width="16"
          height="16"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="1.6"
          stroke-linecap="round"
          stroke-linejoin="round"
        >
          <path d="M7 14V3H3v11h4Zm0-1 5 8c3 0 2-4 1-7h6a2 2 0 0 0 2-2l-2-7a2 2 0 0 0-2-2H7" />
        </svg>
      </button>
    </div>
  );
}
