// SPDX-License-Identifier: AGPL-3.0-only
import { useState, type KeyboardEvent, type SubmitEvent } from 'react';

import { FormAlert } from '@/components/form-alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { errorMessage } from '@/lib/error-message';
import { strings } from '@/strings';

import { useSetConversationTags } from '../api';

export function ConversationTagsEditor({
  workspaceId,
  conversationId,
  value,
}: {
  workspaceId: string;
  conversationId: string;
  value: string[];
}) {
  const [edited, setEdited] = useState<{ base: string; tags: string[] } | null>(null);
  const [draft, setDraft] = useState('');
  const mutation = useSetConversationTags(workspaceId, conversationId);
  const base = JSON.stringify(value);
  const currentTags = edited?.base === base ? edited.tags : value;

  function updateTags(next: string[]): void {
    setEdited({ base, tags: next });
  }

  function addTag(event: KeyboardEvent<HTMLInputElement>): void {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    const tag = draft.trim().toLowerCase();
    if (
      !/^[a-z0-9][a-z0-9-]{0,31}$/.test(tag) ||
      currentTags.includes(tag) ||
      currentTags.length >= 20
    )
      return;
    updateTags([...currentTags, tag]);
    setDraft('');
  }

  function save(event: SubmitEvent<HTMLFormElement>): void {
    event.preventDefault();
    mutation.mutate(currentTags);
  }

  return (
    <form className="space-y-2 border-t bg-muted/25 p-4 sm:px-5" onSubmit={save}>
      <Label htmlFor="conversation-tags">{strings.conversations.detail.tags}</Label>
      <div className="flex flex-wrap items-center gap-2">
        {currentTags.map((tag) => (
          <Badge key={tag} variant="secondary" className="gap-1">
            {tag}
            <button
              type="button"
              aria-label={strings.conversations.detail.removeTag(tag)}
              className="rounded-full px-1 text-muted-foreground hover:text-foreground"
              onClick={() => {
                updateTags(currentTags.filter((candidate) => candidate !== tag));
              }}
            >
              ×
            </button>
          </Badge>
        ))}
        <Input
          id="conversation-tags"
          value={draft}
          placeholder={strings.conversations.detail.tagPlaceholder}
          className="h-9 min-w-48 flex-1"
          onChange={(event) => {
            setDraft(event.target.value);
          }}
          onKeyDown={addTag}
        />
        <Button type="submit" size="sm" disabled={mutation.isPending}>
          {strings.conversations.detail.saveTags}
        </Button>
      </div>
      {mutation.error ? <FormAlert message={errorMessage(mutation.error)} /> : null}
      {mutation.isSuccess ? (
        <p role="status" className="text-xs text-muted-foreground">
          {strings.conversations.detail.tagSaved}
        </p>
      ) : null}
    </form>
  );
}
