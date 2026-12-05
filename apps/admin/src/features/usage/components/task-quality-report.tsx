// SPDX-License-Identifier: AGPL-3.0-only
import { Link } from '@tanstack/react-router';
import { useState } from 'react';

import { FormAlert } from '@/components/form-alert';
import { NativeSelect } from '@/components/native-select';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useBots } from '@/features/bots/api';
import { errorMessage } from '@/lib/error-message';
import { strings } from '@/strings';

import {
  useSaveTaskReview,
  useTaskQuality,
  useTaskQualityRunDetail,
  useTaskReviewQueue,
  useCursorPager,
  type UsageRange,
} from '../api';

function defaultRange(): UsageRange {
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

function percent(value: number | null): string {
  return value === null ? '—' : `${(value * 100).toFixed(1)}%`;
}

function seconds(value: number | null): string {
  return value === null ? '—' : `${String(Math.round(value))}s`;
}

function QualityReview({
  workspaceId,
  range,
  row,
}: {
  workspaceId: string;
  range: UsageRange;
  row: NonNullable<ReturnType<typeof useTaskReviewQueue>['data']>['data'][number];
}) {
  const save = useSaveTaskReview(workspaceId, range);
  const [detailOpen, setDetailOpen] = useState(false);
  const detail = useTaskQualityRunDetail(workspaceId, row.runId, detailOpen);
  const [score, setScore] = useState<'good' | 'mixed' | 'poor'>(row.review?.score ?? 'mixed');
  const [reason, setReason] = useState<
    | 'correct_result'
    | 'incomplete_result'
    | 'incorrect_result'
    | 'unsafe_or_unauthorized'
    | 'handoff_needed'
    | 'other'
  >(row.review?.reason ?? 'incomplete_result');
  const status = row.actionReceiptStatus ?? strings.usage.noActionReceipt;

  return (
    <li className="ledger-panel space-y-3 p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="font-medium">
            {row.procedureName} · v{row.procedureVersion}
          </h3>
          <p className="text-sm text-muted-foreground">
            {row.botName} · {strings.usage.taskRunStatus}: {row.status} ·{' '}
            {strings.usage.taskVerification}: {row.verificationStatus}
          </p>
        </div>
        <Link
          to="/w/$workspaceId/conversations/$conversationId"
          params={{ workspaceId, conversationId: row.conversationId }}
          className="inline-flex min-h-10 items-center underline underline-offset-2"
        >
          {strings.conversations.open}
        </Link>
      </div>
      <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
        <div>
          <dt className="text-muted-foreground">{strings.usage.taskActionReceipt}</dt>
          <dd>{status}</dd>
        </div>
        <div>
          <dt className="text-muted-foreground">{strings.usage.taskTraceCount}</dt>
          <dd>{row.traceCount}</dd>
        </div>
        <div>
          <dt className="text-muted-foreground">{strings.usage.taskStartedAt}</dt>
          <dd>{new Date(row.createdAt).toLocaleString()}</dd>
        </div>
      </dl>
      <div className="space-y-2 border-t pt-3">
        <Button
          size="sm"
          variant="outline"
          aria-expanded={detailOpen}
          onClick={() => {
            setDetailOpen((open) => !open);
          }}
        >
          {detailOpen ? strings.usage.taskHideDetails : strings.usage.taskShowDetails}
        </Button>
        {detailOpen ? (
          <div className="space-y-3 rounded-md bg-muted/40 p-3">
            {detail.isLoading ? <p role="status">{strings.app.loading}</p> : null}
            <FormAlert message={errorMessage(detail.error)} />
            {detail.data ? (
              <>
                <div>
                  <h4 className="text-sm font-medium">{strings.usage.taskActionReceipts}</h4>
                  {detail.data.actions.length === 0 ? (
                    <p className="text-sm text-muted-foreground">{strings.usage.taskNoReceipts}</p>
                  ) : null}
                  <ul className="mt-1 space-y-1 text-sm">
                    {detail.data.actions.map((action) => (
                      <li key={action.runId}>
                        {action.actionName} v{action.actionVersion} · {action.runStatus} ·{' '}
                        {action.receiptStatus ?? strings.usage.noActionReceipt}
                        {action.evidenceSource ? ` · ${action.evidenceSource}` : ''}
                        {action.verifiedAt
                          ? ` · ${new Date(action.verifiedAt).toLocaleString()}`
                          : ''}
                      </li>
                    ))}
                  </ul>
                </div>
                <div>
                  <h4 className="text-sm font-medium">{strings.usage.taskRedactedTraces}</h4>
                  {detail.data.traces.length === 0 ? (
                    <p className="text-sm text-muted-foreground">{strings.usage.taskNoTraces}</p>
                  ) : null}
                  <ul className="mt-1 space-y-1 text-sm">
                    {detail.data.traces.map((trace) => (
                      <li key={trace.traceId}>
                        {trace.model ?? strings.usage.taskUnknownModel} · {trace.decision} ·{' '}
                        {trace.inputTokens}/{trace.outputTokens}/{trace.embeddingTokens}{' '}
                        {strings.usage.taskTokens} · {trace.costUsd} USD ·{' '}
                        {trace.latencyMs === null ? '—' : `${String(trace.latencyMs)}ms`} ·{' '}
                        {new Date(trace.createdAt).toLocaleString()}
                      </li>
                    ))}
                  </ul>
                  <p className="mt-2 text-xs text-muted-foreground">
                    {strings.usage.taskTraceRedactionNote}
                  </p>
                </div>
              </>
            ) : null}
          </div>
        ) : null}
      </div>
      <form
        className="flex flex-wrap items-end gap-3 border-t pt-3"
        onSubmit={(event) => {
          event.preventDefault();
          save.mutate({ runId: row.runId, score, reason });
        }}
      >
        <div className="space-y-1">
          <Label htmlFor={`review-score-${row.runId}`}>{strings.usage.taskReviewScore}</Label>
          <NativeSelect
            id={`review-score-${row.runId}`}
            value={score}
            onChange={(event) => {
              setScore(event.target.value as typeof score);
            }}
          >
            <option value="good">{strings.usage.taskReviewGood}</option>
            <option value="mixed">{strings.usage.taskReviewMixed}</option>
            <option value="poor">{strings.usage.taskReviewPoor}</option>
          </NativeSelect>
        </div>
        <div className="space-y-1">
          <Label htmlFor={`review-reason-${row.runId}`}>{strings.usage.taskReviewReason}</Label>
          <NativeSelect
            id={`review-reason-${row.runId}`}
            value={reason}
            onChange={(event) => {
              setReason(event.target.value as typeof reason);
            }}
          >
            <option value="correct_result">{strings.usage.taskReasonCorrect}</option>
            <option value="incomplete_result">{strings.usage.taskReasonIncomplete}</option>
            <option value="incorrect_result">{strings.usage.taskReasonIncorrect}</option>
            <option value="unsafe_or_unauthorized">{strings.usage.taskReasonUnsafe}</option>
            <option value="handoff_needed">{strings.usage.taskReasonHandoff}</option>
            <option value="other">{strings.usage.taskReasonOther}</option>
          </NativeSelect>
        </div>
        <Button type="submit" size="sm" disabled={save.isPending}>
          {row.review ? strings.usage.taskReviewUpdate : strings.usage.taskReviewSave}
        </Button>
        {row.review ? (
          <span className="text-sm text-muted-foreground">
            {strings.usage.taskPreviouslyReviewed}: {row.review.score} · {row.review.reason}
          </span>
        ) : null}
        {save.isError ? (
          <span role="alert" className="text-sm text-destructive">
            {errorMessage(save.error)}
          </span>
        ) : null}
      </form>
    </li>
  );
}

export function TaskQualityReport({ workspaceId }: { workspaceId: string }) {
  const initial = defaultRange();
  const [from, setFrom] = useState(initial.from);
  const [to, setTo] = useState(initial.to);
  const [botId, setBotId] = useState('');
  const [range, setRange] = useState<UsageRange>(initial);
  const [rangeError, setRangeError] = useState(false);
  const reviewPager = useCursorPager();
  const bots = useBots(workspaceId);
  const report = useTaskQuality(workspaceId, range);
  const reviews = useTaskReviewQueue(workspaceId, {
    ...range,
    ...(reviewPager.cursor === undefined ? {} : { cursor: reviewPager.cursor }),
  });
  const nextCursor = reviews.data?.nextCursor;

  return (
    <div className="space-y-5">
      <header>
        <h1 className="page-heading">{strings.usage.taskQuality}</h1>
        <p className="text-sm text-muted-foreground">{strings.usage.taskQualityIntro}</p>
      </header>
      <form
        className="ledger-panel grid gap-4 p-5 sm:grid-cols-2 lg:grid-cols-4"
        onSubmit={(event) => {
          event.preventDefault();
          const valid = validRange(from, to);
          setRangeError(!valid);
          if (valid) {
            reviewPager.reset();
            setRange({ from, to, ...(botId ? { botId } : {}) });
          }
        }}
      >
        <div className="space-y-2">
          <Label htmlFor="task-quality-from">{strings.usage.from}</Label>
          <Input
            id="task-quality-from"
            type="date"
            value={from}
            onChange={(e) => {
              setFrom(e.target.value);
            }}
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor="task-quality-to">{strings.usage.to}</Label>
          <Input
            id="task-quality-to"
            type="date"
            value={to}
            onChange={(e) => {
              setTo(e.target.value);
            }}
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor="task-quality-bot">{strings.conversations.bot}</Label>
          <NativeSelect
            id="task-quality-bot"
            value={botId}
            onChange={(e) => {
              setBotId(e.target.value);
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
        <Button type="submit" className="self-end">
          {strings.usage.apply}
        </Button>
      </form>
      {rangeError ? (
        <p role="alert" className="text-sm text-destructive">
          {strings.usage.taskQualityInvalidRange}
        </p>
      ) : null}
      <FormAlert message={errorMessage(report.error) ?? errorMessage(reviews.error)} />
      {report.isLoading || reviews.isLoading ? <p role="status">{strings.app.loading}</p> : null}

      <section className="space-y-3" aria-labelledby="task-procedures-heading">
        <h2 id="task-procedures-heading" className="text-lg font-semibold">
          {strings.usage.taskProcedures}
        </h2>
        <p className="text-sm text-muted-foreground">{strings.usage.taskDenominators}</p>
        {report.data?.procedures.length === 0 ? (
          <p role="status" className="rounded-md border p-4 text-sm text-muted-foreground">
            {strings.usage.taskQualityEmpty}
          </p>
        ) : null}
        <ul className="space-y-3">
          {(report.data?.procedures ?? []).map((row) => (
            <li
              key={`${row.botId}:${row.procedureId}:${String(row.procedureVersion)}`}
              className="ledger-panel space-y-3 p-4"
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h3 className="font-medium">
                    {row.procedureName} · v{row.procedureVersion}
                  </h3>
                  <p className="text-sm text-muted-foreground">
                    {row.botName} · {row.starts} {strings.usage.taskStarts}
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  {row.flags.map((flag) => (
                    <span key={flag.code} className="rounded-full border px-2 py-1 text-xs">
                      {strings.usage.taskFlagLabels[flag.code]} · n={flag.sampleSize}
                    </span>
                  ))}
                </div>
              </div>
              <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-3 lg:grid-cols-5">
                <div>
                  <dt className="text-muted-foreground">{strings.usage.taskVerified}</dt>
                  <dd>
                    {row.verifiedCompletions} / {row.sampleSize}
                  </dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">{strings.usage.taskConfirmed}</dt>
                  <dd>{row.customerConfirmed}</dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">{strings.usage.taskFailuresUnknown}</dt>
                  <dd>
                    {row.failures} / {row.unknownResults}
                  </dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">{strings.usage.taskHandoffRate}</dt>
                  <dd>
                    {row.interventions} / {row.sampleSize} ({percent(row.handoffRate)})
                  </dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">{strings.usage.taskRepeatRate}</dt>
                  <dd>
                    {row.repeatContacts} / {row.repeatContactSample} (
                    {percent(row.repeatContactRate)})
                  </dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">{strings.usage.taskCompletionTime}</dt>
                  <dd>
                    median {seconds(row.medianCompletionSeconds)} · p90{' '}
                    {seconds(row.p90CompletionSeconds)}
                  </dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">{strings.usage.taskCostVerified}</dt>
                  <dd>
                    {row.costPerVerifiedCompletionUsd ?? '—'} / {row.totalCostUsd} USD
                  </dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">{strings.usage.taskActionErrors}</dt>
                  <dd>
                    {row.actionFailures + row.actionUnknown} / {row.actionResultSample}{' '}
                    {strings.usage.taskOutcomesKnown} ({percent(row.actionErrorRate)})
                  </dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">{strings.usage.taskSimulationPass}</dt>
                  <dd>
                    {row.simulationCases} {strings.usage.taskCases} ·{' '}
                    {percent(row.simulationPassRate)}
                  </dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">{strings.usage.taskBaseline}</dt>
                  <dd>
                    {strings.usage.taskHandoffRate} {percent(row.baselineHandoffRate)} ·{' '}
                    {strings.usage.taskRepeatRate} {percent(row.baselineRepeatContactRate)}
                  </dd>
                </div>
              </dl>
            </li>
          ))}
        </ul>
      </section>

      <section className="space-y-3" aria-labelledby="task-actions-heading">
        <h2 id="task-actions-heading" className="text-lg font-semibold">
          {strings.usage.taskActions}
        </h2>
        <p className="text-sm text-muted-foreground">{strings.usage.taskActionCostHint}</p>
        {report.data?.actions.length === 0 ? (
          <p className="text-sm text-muted-foreground">{strings.usage.taskActionsEmpty}</p>
        ) : null}
        <ul className="space-y-2">
          {(report.data?.actions ?? []).map((row) => (
            <li
              key={`${row.botId}:${row.actionId}:${String(row.actionVersion)}:${String(row.procedureVersion)}`}
              className="ledger-panel flex flex-wrap justify-between gap-3 p-4 text-sm"
            >
              <div>
                <h3 className="font-medium">
                  {row.actionName} · v{row.actionVersion}
                </h3>
                <p className="text-muted-foreground">
                  {row.botName} · {row.procedureName} v{row.procedureVersion}
                </p>
              </div>
              <p>
                {strings.usage.taskAttempts}: {row.attempts} · {strings.usage.taskOutcomesKnown}:{' '}
                {row.resultSample} · {strings.usage.taskVerified}: {row.verified} ·{' '}
                {strings.usage.taskFailuresUnknown}: {row.failed}/{row.unknown} ·{' '}
                {strings.usage.taskErrorRate}: {percent(row.errorRate)} · {strings.usage.taskCost}:{' '}
                {row.totalCostUsd} USD
              </p>
              {row.flags.map((flag) => (
                <span key={flag.code} className="rounded-full border px-2 py-1 text-xs">
                  {strings.usage.taskFlagLabels[flag.code]}
                </span>
              ))}
            </li>
          ))}
        </ul>
      </section>

      <section className="space-y-3" aria-labelledby="task-review-heading">
        <h2 id="task-review-heading" className="text-lg font-semibold">
          {strings.usage.taskReviewQueue}
        </h2>
        <p className="text-sm text-muted-foreground">{strings.usage.taskReviewQueueIntro}</p>
        {reviews.data?.data.length === 0 ? (
          <p role="status" className="rounded-md border p-4 text-sm text-muted-foreground">
            {strings.usage.taskReviewQueueEmpty}
          </p>
        ) : null}
        <ul className="space-y-3">
          {(reviews.data?.data ?? []).map((row) => (
            <QualityReview key={row.runId} workspaceId={workspaceId} range={range} row={row} />
          ))}
        </ul>
        <nav aria-label={strings.usage.taskReviewQueue} className="flex gap-2">
          {reviewPager.hasPrevious ? (
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                reviewPager.previous();
              }}
            >
              {strings.app.previousPage}
            </Button>
          ) : null}
          {nextCursor ? (
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                reviewPager.next(nextCursor);
              }}
            >
              {strings.app.nextPage}
            </Button>
          ) : null}
        </nav>
      </section>
    </div>
  );
}
