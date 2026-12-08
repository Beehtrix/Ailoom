// SPDX-License-Identifier: AGPL-3.0-only
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';

import { strings } from '@/strings';
import { mockApi } from '@/test/fetch';
import { renderWithQuery } from '@/test/render';

import { ConversationTagsEditor } from './components/conversation-tags-editor';

describe('ConversationTagsEditor', () => {
  it('adds and removes chips, then saves the normalized tag set', async () => {
    const calls = mockApi({
      'PATCH /api/v1/workspaces/ws/conversations/c1/tags': [200, { tags: ['returns'] }],
    });
    renderWithQuery(
      <ConversationTagsEditor workspaceId="ws" conversationId="c1" value={['billing']} />,
    );

    const input = screen.getByLabelText(strings.conversations.detail.tags);
    await userEvent.type(input, 'Returns{Enter}');
    expect(screen.getByText('returns')).toBeInTheDocument();
    await userEvent.click(
      screen.getByRole('button', { name: strings.conversations.detail.removeTag('billing') }),
    );
    await userEvent.click(
      screen.getByRole('button', { name: strings.conversations.detail.saveTags }),
    );

    expect(calls.at(-1)?.body).toEqual({ tags: ['returns'] });
    expect(await screen.findByRole('status')).toHaveTextContent(
      strings.conversations.detail.tagSaved,
    );
  });
});
