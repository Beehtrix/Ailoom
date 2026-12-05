// SPDX-License-Identifier: AGPL-3.0-only
import { Link } from '@tanstack/react-router';
import { useState } from 'react';

import { FormAlert } from '@/components/form-alert';
import { NativeSelect } from '@/components/native-select';
import { hasRole, useWorkspaceRole } from '@/components/role-gate';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useBots } from '@/features/bots/api';
import { useCreateEvalCase, useEvalDatasets } from '@/features/eval/api';
import { errorMessage } from '@/lib/error-message';
import { strings } from '@/strings';
import type { ImprovementGroup, ImprovementIssue } from '@app/shared';

import {
  useCreateImprovementSuggestion,
  useDecideImprovementSuggestion,
  useImprovementGroups,
  useLinkImprovementSuggestion,
  useMoveImprovementIssue,
  useRenameImprovementGroup,
  useReviewImprovementGroup,
  type UsageRange,
} from '../api';

function recentRange(): UsageRange {
  const end = new Date();
  const start = new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth(), end.getUTCDate() - 29));
  return { from: start.toISOString().slice(0, 10), to: end.toISOString().slice(0, 10) };
}

function validRange(from: string, to: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) || from > to) {
    return false;
  }
  const start = Date.parse(`${from}T00:00:00.000Z`);
  const end = Date.parse(`${to}T00:00:00.000Z`);
  const days = (end - start) / 86_400_000 + 1;
  return Number.isFinite(days) && days <= 90;
}

function issueLabel(type: ImprovementGroup['issueType']): string {
  switch (type) {
    case 'unanswered_question':
      return 'Unanswered question';
    case 'procedure_failure':
      return 'Procedure failure';
    case 'repeated_handoff':
      return 'Repeated handoff';
    case 'customer_complaint':
      return 'Customer complaint';
  }
}

function IssueMove({
  workspaceId,
  group,
  issue,
  groups,
}: {
  workspaceId: string;
  group: ImprovementGroup;
  issue: ImprovementIssue;
  groups: ImprovementGroup[];
}) {
  const [target, setTarget] = useState('');
  const [newLabel, setNewLabel] = useState('');
  const move = useMoveImprovementIssue(workspaceId);
  const options = groups.filter(
    (candidate) =>
      candidate.id !== group.id &&
      candidate.botId === group.botId &&
      candidate.issueType === group.issueType,
  );
  return (
    <div className="flex flex-wrap items-end gap-2 border-t pt-2">
      <div className="space-y-1">
        <Label htmlFor={`move-${issue.sourceId}`} className="text-xs">
          {strings.usage.improvementsMove}
        </Label>
        <NativeSelect
          id={`move-${issue.sourceId}`}
          value={target}
          onChange={(event) => {
            setTarget(event.target.value);
          }}
        >
          <option value="">{strings.usage.improvementsChooseGroup}</option>
          {options.map((option) => (
            <option key={option.id} value={option.id}>
              {option.label}
            </option>
          ))}
          <option value="new">Create a group</option>
        </NativeSelect>
      </div>
      {target === 'new' ? (
        <Input
          aria-label={strings.usage.improvementsNewGroup}
          className="max-w-64"
          maxLength={160}
          value={newLabel}
          onChange={(event) => {
            setNewLabel(event.target.value);
          }}
        />
      ) : null}
      <Button
        size="sm"
        variant="outline"
        disabled={
          move.isPending || target === '' || (target === 'new' && newLabel.trim().length < 2)
        }
        onClick={() => {
          move.mutate({
            groupId: group.id,
            sourceType: issue.sourceType,
            sourceId: issue.sourceId,
            ...(target === 'new' ? { newGroupLabel: newLabel.trim() } : { targetGroupId: target }),
          });
        }}
      >
        {strings.usage.improvementsMove}
      </Button>
      <FormAlert message={errorMessage(move.error)} />
    </div>
  );
}

function RegressionCaseLink({
  workspaceId,
  group,
  suggestion,
}: {
  workspaceId: string;
  group: ImprovementGroup;
  suggestion: ImprovementGroup['suggestions'][number];
}) {
  const [datasetId, setDatasetId] = useState('');
  const [question, setQuestion] = useState(group.examples[0]?.text ?? '');
  const [expectedAnswer, setExpectedAnswer] = useState('');
  const [caseId, setCaseId] = useState('');
  const datasets = useEvalDatasets(workspaceId, group.botId, true);
  const addCase = useCreateEvalCase(workspaceId, group.botId, datasetId);
  const link = useLinkImprovementSuggestion(workspaceId);

  if (suggestion.status !== 'approved') return null;
  return (
    <div className="space-y-3 rounded-md border p-3">
      <p className="text-sm">{strings.usage.improvementsRegressionIntro}</p>
      {datasets.data?.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          {strings.usage.improvementsNoDatasets}{' '}
          <Link
            to="/w/$workspaceId/bots/$botId/evaluate"
            params={{ workspaceId, botId: group.botId }}
            className="underline underline-offset-2"
          >
            Open evaluations
          </Link>
        </p>
      ) : null}
      <div className="grid gap-3 md:grid-cols-2">
        <div className="space-y-1">
          <Label htmlFor={`dataset-${suggestion.suggestionId}`}>
            {strings.usage.improvementsDataset}
          </Label>
          <NativeSelect
            id={`dataset-${suggestion.suggestionId}`}
            value={datasetId}
            onChange={(event) => {
              setDatasetId(event.target.value);
            }}
          >
            <option value="">{strings.usage.improvementsDataset}</option>
            {(datasets.data ?? []).map((dataset) => (
              <option key={dataset.id} value={dataset.id}>
                {dataset.name}
              </option>
            ))}
          </NativeSelect>
        </div>
        <div className="space-y-1">
          <Label htmlFor={`question-${suggestion.suggestionId}`}>{strings.usage.question}</Label>
          <textarea
            id={`question-${suggestion.suggestionId}`}
            className="min-h-20 w-full rounded-md border border-input bg-transparent p-3 text-sm"
            maxLength={2000}
            value={question}
            onChange={(event) => {
              setQuestion(event.target.value);
            }}
          />
        </div>
        <div className="space-y-1 md:col-span-2">
          <Label htmlFor={`answer-${suggestion.suggestionId}`}>
            {strings.usage.improvementsExpectedAnswer}
          </Label>
          <textarea
            id={`answer-${suggestion.suggestionId}`}
            className="min-h-20 w-full rounded-md border border-input bg-transparent p-3 text-sm"
            maxLength={8000}
            value={expectedAnswer}
            onChange={(event) => {
              setExpectedAnswer(event.target.value);
            }}
          />
        </div>
      </div>
      {caseId === '' ? (
        <Button
          size="sm"
          disabled={
            !datasetId ||
            question.trim() === '' ||
            expectedAnswer.trim() === '' ||
            addCase.isPending
          }
          onClick={() => {
            addCase.mutate(
              {
                question: question.trim(),
                expectedAnswer: expectedAnswer.trim(),
                expectedDocumentIds: [],
                toolFixtures: [],
                history: [],
                mustInclude: [],
                mustNotInclude: [],
                needsExpectation: false,
                origin: group.issueType === 'customer_complaint' ? 'feedback' : 'correction',
                originRef: group.examples[0]?.sourceId ?? suggestion.suggestionId,
              },
              {
                onSuccess: (result) => {
                  setCaseId(result.data[0]?.id ?? '');
                },
              },
            );
          }}
        >
          {strings.usage.improvementsAddRegression}
        </Button>
      ) : (
        <Button
          size="sm"
          disabled={link.isPending}
          onClick={() => {
            link.mutate({
              suggestionId: suggestion.suggestionId,
              resourceType: 'eval_case',
              resourceId: caseId,
            });
          }}
        >
          {strings.usage.improvementsLinkCase}
        </Button>
      )}
      <FormAlert message={errorMessage(datasets.error ?? addCase.error ?? link.error)} />
    </div>
  );
}

function ResourceLinkForm({
  workspaceId,
  group,
  suggestion,
}: {
  workspaceId: string;
  group: ImprovementGroup;
  suggestion: ImprovementGroup['suggestions'][number];
}) {
  const [resourceId, setResourceId] = useState('');
  const [version, setVersion] = useState('');
  const link = useLinkImprovementSuggestion(workspaceId);
  if (suggestion.status !== 'approved' || suggestion.kind === 'regression_case') return null;
  const resourceType =
    suggestion.kind === 'knowledge_edit' ? 'knowledge_source' : 'procedure_version';
  const gatePath =
    resourceType === 'knowledge_source'
      ? '/w/$workspaceId/bots/$botId/knowledge'
      : '/w/$workspaceId/bots/$botId/procedures';
  return (
    <div className="space-y-2">
      <Link
        to={gatePath}
        params={{ workspaceId, botId: group.botId }}
        className="text-sm underline underline-offset-2"
      >
        Open the {resourceType === 'knowledge_source' ? 'knowledge review' : 'procedure release'}{' '}
        gate
      </Link>
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          link.mutate({
            suggestionId: suggestion.suggestionId,
            resourceType,
            resourceId,
            ...(resourceType === 'procedure_version' ? { resourceVersion: Number(version) } : {}),
          });
        }}
      >
        <div className="space-y-1">
          <Label htmlFor={`resource-${suggestion.suggestionId}`}>
            {strings.usage.improvementsResourceId}
          </Label>
          <Input
            id={`resource-${suggestion.suggestionId}`}
            value={resourceId}
            onChange={(event) => {
              setResourceId(event.target.value);
            }}
          />
        </div>
        {resourceType === 'procedure_version' ? (
          <div className="space-y-1">
            <Label htmlFor={`version-${suggestion.suggestionId}`}>
              {strings.usage.improvementsResourceVersion}
            </Label>
            <Input
              id={`version-${suggestion.suggestionId}`}
              type="number"
              min={1}
              step={1}
              value={version}
              onChange={(event) => {
                setVersion(event.target.value);
              }}
            />
          </div>
        ) : null}
        <Button
          size="sm"
          type="submit"
          disabled={
            !resourceId ||
            (resourceType === 'procedure_version' && (!version || Number(version) < 1)) ||
            link.isPending
          }
        >
          {strings.usage.improvementsLinkResource}
        </Button>
        <FormAlert message={errorMessage(link.error)} />
      </form>
    </div>
  );
}

function SuggestionReview({
  workspaceId,
  group,
  suggestion,
  isAdmin,
}: {
  workspaceId: string;
  group: ImprovementGroup;
  suggestion: ImprovementGroup['suggestions'][number];
  isAdmin: boolean;
}) {
  const [reason, setReason] = useState('');
  const decide = useDecideImprovementSuggestion(workspaceId);
  return (
    <li className="space-y-3 rounded-md border bg-background p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="font-medium">{suggestion.title}</p>
          <p className="text-xs text-muted-foreground">
            {suggestion.kind.replaceAll('_', ' ')} · {suggestion.status}
          </p>
        </div>
        {suggestion.linkedAt ? (
          <span className="text-xs text-muted-foreground">
            {strings.usage.improvementsLinked}: {new Date(suggestion.linkedAt).toLocaleString()}
          </span>
        ) : null}
      </div>
      <p className="text-sm text-muted-foreground">{suggestion.title}</p>
      {suggestion.status === 'draft' && isAdmin ? (
        <div className="flex flex-wrap items-end gap-2">
          <Button
            size="sm"
            disabled={decide.isPending}
            onClick={() => {
              decide.mutate({ suggestionId: suggestion.suggestionId, decision: 'approve' });
            }}
          >
            {strings.usage.improvementsApprove}
          </Button>
          <div className="space-y-1">
            <Label htmlFor={`reject-${suggestion.suggestionId}`}>
              {strings.usage.improvementsRejectReason}
            </Label>
            <Input
              id={`reject-${suggestion.suggestionId}`}
              maxLength={500}
              value={reason}
              onChange={(event) => {
                setReason(event.target.value);
              }}
            />
          </div>
          <Button
            size="sm"
            variant="outline"
            disabled={decide.isPending || reason.trim().length < 2}
            onClick={() => {
              decide.mutate({ suggestionId: suggestion.suggestionId, decision: 'reject', reason });
            }}
          >
            {strings.usage.improvementsReject}
          </Button>
        </div>
      ) : null}
      {suggestion.status === 'approved' && isAdmin ? (
        suggestion.kind === 'regression_case' ? (
          <RegressionCaseLink workspaceId={workspaceId} group={group} suggestion={suggestion} />
        ) : (
          <ResourceLinkForm workspaceId={workspaceId} group={group} suggestion={suggestion} />
        )
      ) : null}
      {suggestion.status === 'approved' ? (
        <p className="text-xs text-muted-foreground">{strings.usage.improvementsReviewStatus}</p>
      ) : null}
      <FormAlert message={errorMessage(decide.error)} />
    </li>
  );
}

function ImprovementGroupCard({
  workspaceId,
  group,
  groups,
  isAdmin,
}: {
  workspaceId: string;
  group: ImprovementGroup;
  groups: ImprovementGroup[];
  isAdmin: boolean;
}) {
  const [label, setLabel] = useState(group.label);
  const [reviewNote, setReviewNote] = useState(group.reviewNote ?? '');
  const [kind, setKind] = useState<'knowledge_edit' | 'procedure_edit' | 'regression_case'>(
    'regression_case',
  );
  const rename = useRenameImprovementGroup(workspaceId);
  const review = useReviewImprovementGroup(workspaceId);
  const create = useCreateImprovementSuggestion(workspaceId);
  const maxDaily = Math.max(1, ...group.daily.map(({ count }) => count));
  const linkedDates = group.suggestions
    .flatMap((suggestion) => (suggestion.linkedAt ? [suggestion.linkedAt.slice(0, 10)] : []))
    .sort();
  return (
    <section className="ledger-panel space-y-4 p-4">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-xs text-muted-foreground">
            {issueLabel(group.issueType)} · {group.botName}
          </p>
          <div className="mt-1 flex flex-wrap items-center gap-2">
            <Input
              aria-label="Issue group name"
              className="max-w-lg"
              maxLength={160}
              value={label}
              onChange={(event) => {
                setLabel(event.target.value);
              }}
            />
            <Button
              size="sm"
              variant="outline"
              disabled={rename.isPending || label.trim().length < 2 || label === group.label}
              onClick={() => {
                rename.mutate({ groupId: group.id, label: label.trim() });
              }}
            >
              {strings.usage.improvementsRename}
            </Button>
          </div>
          <p className="mt-1 text-sm text-muted-foreground">
            {group.occurrenceCount} {strings.usage.improvementsCount}
          </p>
        </div>
        {group.reviewedAt ? (
          <span className="rounded-full bg-muted px-3 py-1 text-xs">
            Reviewed {new Date(group.reviewedAt).toLocaleDateString()}
          </span>
        ) : null}
      </header>

      <div>
        <h3 className="text-sm font-medium">{strings.usage.improvementsTimeline}</h3>
        <ul className="mt-2 flex flex-wrap gap-2">
          {group.daily.map(({ day, count }) => (
            <li key={day} className="min-w-24 rounded-md bg-muted/50 px-3 py-2 text-sm">
              <span className="block text-xs text-muted-foreground">{day}</span>
              <span className="font-medium">{count}</span>
              <span
                aria-hidden="true"
                className="mt-1 block h-1 rounded bg-primary"
                style={{ width: `${String(Math.max(8, (count / maxDaily) * 100))}%` }}
              />
            </li>
          ))}
        </ul>
        {linkedDates.length > 0 ? (
          <p className="mt-2 text-xs text-muted-foreground">
            Change linked on {linkedDates.join(', ')}. Compare the daily issue counts after each
            date.
          </p>
        ) : null}
      </div>

      <div>
        <h3 className="font-medium">{strings.usage.improvementsExamples}</h3>
        <ul className="mt-2 space-y-3">
          {group.examples.map((issue) => (
            <li key={`${issue.sourceType}:${issue.sourceId}`} className="rounded-md border p-3">
              <p className="whitespace-pre-wrap break-words text-sm">{issue.text}</p>
              <div className="mt-2 flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
                <span>{new Date(issue.createdAt).toLocaleString()}</span>
                <Link
                  to="/w/$workspaceId/conversations/$conversationId"
                  params={{ workspaceId, conversationId: issue.conversationId }}
                  className="underline underline-offset-2"
                >
                  {strings.conversations.open}
                </Link>
                {issue.procedureName ? (
                  <span>
                    {issue.procedureName} · v{issue.procedureVersion}
                  </span>
                ) : null}
              </div>
              <IssueMove workspaceId={workspaceId} group={group} issue={issue} groups={groups} />
            </li>
          ))}
        </ul>
      </div>

      <div className="space-y-3 border-t pt-3">
        <div className="space-y-1">
          <Label htmlFor={`review-note-${group.id}`}>{strings.usage.improvementsReviewNote}</Label>
          <textarea
            id={`review-note-${group.id}`}
            className="min-h-16 w-full rounded-md border border-input bg-transparent p-3 text-sm"
            maxLength={1000}
            value={reviewNote}
            onChange={(event) => {
              setReviewNote(event.target.value);
            }}
          />
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <Button
            size="sm"
            variant="outline"
            disabled={review.isPending}
            onClick={() => {
              review.mutate({ groupId: group.id, note: reviewNote });
            }}
          >
            {strings.usage.improvementsReview}
          </Button>
          <div className="space-y-1">
            <Label htmlFor={`suggestion-kind-${group.id}`}>{strings.usage.improvementsKind}</Label>
            <NativeSelect
              id={`suggestion-kind-${group.id}`}
              value={kind}
              onChange={(event) => {
                setKind(event.target.value as typeof kind);
              }}
            >
              <option value="knowledge_edit">{strings.usage.improvementsKnowledge}</option>
              <option value="procedure_edit">{strings.usage.improvementsProcedure}</option>
              <option value="regression_case">{strings.usage.improvementsRegression}</option>
            </NativeSelect>
          </div>
          <Button
            size="sm"
            disabled={!group.reviewedAt || create.isPending}
            onClick={() => {
              create.mutate({ groupId: group.id, kind });
            }}
          >
            {strings.usage.improvementsCreateDraft}
          </Button>
        </div>
        <FormAlert message={errorMessage(rename.error ?? review.error ?? create.error)} />
        {group.suggestions.length > 0 ? (
          <ul className="space-y-2">
            {group.suggestions.map((suggestion) => (
              <SuggestionReview
                key={suggestion.suggestionId}
                workspaceId={workspaceId}
                group={group}
                suggestion={suggestion}
                isAdmin={isAdmin}
              />
            ))}
          </ul>
        ) : null}
      </div>
    </section>
  );
}

export function ImprovementsReport({ workspaceId }: { workspaceId: string }) {
  const initial = recentRange();
  const [from, setFrom] = useState(initial.from);
  const [to, setTo] = useState(initial.to);
  const [range, setRange] = useState(initial);
  const [botId, setBotId] = useState<string | undefined>(undefined);
  const [rangeError, setRangeError] = useState(false);
  const bots = useBots(workspaceId);
  const report = useImprovementGroups(workspaceId, { ...range, ...(botId ? { botId } : {}) });
  const isAdmin = hasRole(useWorkspaceRole(), 'admin');
  const groups = report.data?.groups ?? [];

  return (
    <div className="space-y-4">
      <header>
        <h1 className="page-heading">{strings.usage.improvements}</h1>
        <p className="text-sm text-muted-foreground">{strings.usage.improvementsIntro}</p>
      </header>
      <p className="rounded-md border border-amber-500/40 bg-amber-500/5 p-3 text-sm">
        {strings.usage.improvementsPrivacy}
      </p>
      <form
        className="flex flex-wrap items-end gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          if (!validRange(from, to)) {
            setRangeError(true);
            return;
          }
          setRangeError(false);
          setRange({ from, to });
        }}
      >
        <div className="space-y-1">
          <Label htmlFor="improvements-from">{strings.usage.from}</Label>
          <Input
            id="improvements-from"
            type="date"
            value={from}
            onChange={(event) => {
              setFrom(event.target.value);
            }}
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor="improvements-to">{strings.usage.to}</Label>
          <Input
            id="improvements-to"
            type="date"
            value={to}
            onChange={(event) => {
              setTo(event.target.value);
            }}
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor="improvements-bot">{strings.conversations.bot}</Label>
          <NativeSelect
            id="improvements-bot"
            value={botId ?? ''}
            onChange={(event) => {
              setBotId(event.target.value || undefined);
            }}
          >
            <option value="">{strings.conversations.allBots}</option>
            {(bots.data ?? []).map((bot) => (
              <option key={bot.id} value={bot.id}>
                {bot.name}
              </option>
            ))}
          </NativeSelect>
        </div>
        <Button type="submit">{strings.usage.apply}</Button>
      </form>
      {rangeError ? <p role="alert">{strings.usage.improvementsInvalidRange}</p> : null}
      <FormAlert message={errorMessage(report.error ?? bots.error)} />
      {report.isLoading ? <p role="status">{strings.app.loading}</p> : null}
      {groups.length === 0 && report.data !== undefined ? (
        <p className="text-sm text-muted-foreground">{strings.usage.improvementsEmpty}</p>
      ) : null}
      <div className="space-y-4">
        {groups.map((group) => (
          <ImprovementGroupCard
            key={group.id}
            workspaceId={workspaceId}
            group={group}
            groups={groups}
            isAdmin={isAdmin}
          />
        ))}
      </div>
    </div>
  );
}
