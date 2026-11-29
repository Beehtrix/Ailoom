// SPDX-License-Identifier: AGPL-3.0-only
import { useEffect, useRef, useState } from 'react';

import { FormAlert } from '@/components/form-alert';
import { Button } from '@/components/ui/button';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { errorMessage } from '@/lib/error-message';
import { strings } from '@/strings';
import type { TraceDetail } from '@app/shared';

import { useTrace } from '../api';

function valueOrDash(value: string | number | null | undefined): string {
  return value === null || value === undefined || value === ''
    ? strings.conversations.trace.none
    : String(value);
}

function fallbackSummary(snapshot: unknown): string | null {
  if (snapshot === null || typeof snapshot !== 'object' || !('fallbackFrom' in snapshot)) {
    return null;
  }
  const fallbackFrom = (snapshot as { fallbackFrom?: unknown }).fallbackFrom;
  if (
    fallbackFrom === null ||
    typeof fallbackFrom !== 'object' ||
    !('model' in fallbackFrom) ||
    !('errorCode' in fallbackFrom) ||
    typeof fallbackFrom.model !== 'string' ||
    typeof fallbackFrom.errorCode !== 'string'
  ) {
    return null;
  }
  return strings.conversations.trace.answeredByFallback(fallbackFrom.model, fallbackFrom.errorCode);
}

function Details({ trace }: { trace: TraceDetail }) {
  const [copied, setCopied] = useState(false);
  const fallback = fallbackSummary(trace.requestSnapshot);
  const rows = [
    [strings.conversations.trace.decision, trace.decision],
    [strings.conversations.trace.reason, valueOrDash(trace.decisionReason)],
    [
      strings.conversations.trace.prompt,
      trace.promptVersion === null
        ? strings.conversations.trace.platformPrompt
        : `v${String(trace.promptVersion.version)}`,
    ],
    [
      strings.conversations.trace.chat,
      trace.chat === null
        ? strings.conversations.trace.none
        : `${trace.chat.provider}/${trace.chat.model}${trace.modelRoutingReason === 'simple_question' ? ' · economy route' : ''}${fallback === null ? '' : ` · ${fallback}`}`,
    ],
    [
      strings.conversations.trace.embedding,
      trace.embedding === null
        ? strings.conversations.trace.none
        : `${trace.embedding.provider}/${trace.embedding.model}`,
    ],
    [
      strings.conversations.trace.tokens,
      `${String(trace.inputTokens)} / ${String(trace.outputTokens)} / ${String(trace.embeddingTokens)}`,
    ],
    [
      strings.conversations.trace.cost,
      trace.priceKnown ? `$${trace.costUsd}` : strings.conversations.trace.priceUnknown,
    ],
    [strings.conversations.trace.latency, valueOrDash(trace.latencyMs)],
    [strings.conversations.trace.ttft, valueOrDash(trace.ttftMs)],
    [strings.conversations.trace.feedback, valueOrDash(trace.feedback)],
  ] as const;

  return (
    <div className="space-y-8">
      <section aria-label="Answer and runtime details">
        <h3 className="mb-3 text-base font-semibold">Answer and runtime</h3>
        <div className="grid gap-x-10 lg:grid-cols-2">
          {[rows.slice(0, 5), rows.slice(5)].map((group, index) => (
            <dl key={index} className="min-w-0 text-sm">
              {group.map(([label, value]) => (
                <div
                  key={label}
                  className="grid grid-cols-[7rem_minmax(0,1fr)] gap-x-4 border-b border-border py-2.5 last:border-b-0"
                >
                  <dt className="text-muted-foreground">{label}</dt>
                  <dd className="min-w-0 break-words font-medium">{value}</dd>
                </div>
              ))}
            </dl>
          ))}
        </div>
      </section>

      {trace.error === null ? null : <FormAlert message={trace.error} />}

      <section className="space-y-3">
        <h3 className="text-base font-semibold">Tool calls</h3>
        {trace.toolCalls.length === 0 ? (
          <p className="text-sm text-muted-foreground">{strings.conversations.trace.none}</p>
        ) : (
          <ul className="space-y-2">
            {trace.toolCalls.map((call, index) => (
              <li key={`${call.name}-${String(index)}`} className="rounded-md border p-3 text-sm">
                <p className="font-mono">
                  {call.name}
                  {call.toolVersion === undefined ? '' : ` · v${String(call.toolVersion)}`}
                </p>
                {call.remoteName === undefined ? null : (
                  <p className="mt-1 text-xs text-muted-foreground">
                    {strings.tools.remoteNameLabel}:{' '}
                    <span className="font-mono">{call.remoteName}</span>
                  </p>
                )}
                <p className="mt-1 text-xs text-muted-foreground">
                  {strings.tools.status[call.status]}
                  {call.durationMs === null ? '' : ` ${strings.tools.duration(call.durationMs)}`} ·
                  Inputs: {call.inputFields.join(', ') || '—'} · Returned fields:{' '}
                  {call.outputFields.join(', ') || '—'}
                </p>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="space-y-3">
        <div>
          <h3 className="text-base font-semibold">{strings.conversations.trace.retrieval}</h3>
          <p className="mt-1 max-w-5xl text-sm leading-relaxed text-muted-foreground">
            {trace.retrievalMode === 'hybrid' ? 'Hybrid search' : 'Semantic search'}
            {trace.rerankingApplied ? ` · reranked in ${String(trace.rerankingMs ?? 0)} ms` : ''}
            {trace.rerankingFailure === 'timeout'
              ? ' · reranking timed out; original order used'
              : trace.rerankingFailure !== null && trace.rerankingFailure !== undefined
                ? ' · reranking unavailable; original order used'
                : ''}
            {trace.queryRewritingApplied
              ? ` · follow-up query rewritten in ${String(trace.queryRewritingMs ?? 0)} ms`
              : trace.queryRewritingFailure === 'timeout'
                ? ' · query rewrite timed out; original query used'
                : trace.queryRewritingFailure !== null && trace.queryRewritingFailure !== undefined
                  ? ' · query rewrite unavailable; original query used'
                  : ''}
            {trace.answerVerificationStatus === null || trace.answerVerificationStatus === undefined
              ? ''
              : ` · answer verification ${trace.answerVerificationStatus} in ${String(trace.answerVerificationMs ?? 0)} ms`}
            {trace.retrievalMs === null || trace.retrievalMs === undefined
              ? ''
              : ` · ${String(trace.retrievalMs)} ms`}
            {trace.retrievalCostUsd === null || trace.retrievalCostUsd === undefined
              ? trace.retrievalMs === null || trace.retrievalMs === undefined
                ? ''
                : ' · query embedding price unknown'
              : ` · query embedding $${trace.retrievalCostUsd}`}
          </p>
        </div>
        {trace.retrieval.length === 0 ? (
          <p className="text-sm text-muted-foreground">{strings.conversations.trace.none}</p>
        ) : (
          <>
            <ul className="space-y-3 xl:hidden">
              {trace.retrieval.map((row) => (
                <li key={row.chunkId} className="min-w-0 rounded-md border p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                    <span>
                      {strings.conversations.trace.rank} {row.rank}
                      {row.originalRank !== undefined && row.originalRank !== row.rank
                        ? ` · hybrid ${String(row.originalRank)}`
                        : ''}
                    </span>
                    <span className="tabular-nums">
                      {strings.conversations.trace.score} {row.score.toFixed(3)}
                    </span>
                    <span>
                      {strings.conversations.trace.used}: {row.used ? '✓' : '—'}
                    </span>
                  </div>
                  <p className="mt-2 break-words text-sm font-medium">
                    {row.sourceDeleted
                      ? strings.conversations.trace.deleted
                      : (row.sourceTitle ?? row.documentId ?? strings.conversations.trace.none)}
                  </p>
                  <p className="mt-1 break-words text-sm text-muted-foreground">
                    {row.preview ?? strings.conversations.trace.none}
                  </p>
                  {row.vectorRank !== undefined || row.keywordRank !== undefined ? (
                    <p className="mt-1 text-xs text-muted-foreground">
                      {row.vectorRank === null || row.vectorRank === undefined
                        ? 'No semantic match'
                        : `Semantic rank ${String(row.vectorRank)}`}
                      {' · '}
                      {row.keywordRank === null || row.keywordRank === undefined
                        ? 'No keyword match'
                        : `Keyword rank ${String(row.keywordRank)}`}
                    </p>
                  ) : null}
                </li>
              ))}
            </ul>
            <div className="hidden max-w-full overflow-x-auto xl:block">
              <Table className="min-w-[56rem]">
                <TableHeader>
                  <TableRow>
                    <TableHead>{strings.conversations.trace.rank}</TableHead>
                    <TableHead>{strings.conversations.trace.score}</TableHead>
                    <TableHead>{strings.conversations.trace.used}</TableHead>
                    <TableHead>{strings.conversations.trace.source}</TableHead>
                    <TableHead>{strings.conversations.trace.preview}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {trace.retrieval.map((row) => (
                    <TableRow key={row.chunkId}>
                      <TableCell className="tabular-nums">{row.rank}</TableCell>
                      <TableCell className="tabular-nums">{row.score.toFixed(3)}</TableCell>
                      <TableCell>{row.used ? '✓' : '—'}</TableCell>
                      <TableCell>
                        {row.sourceDeleted ? (
                          <span className="text-muted-foreground">
                            {strings.conversations.trace.deleted}
                          </span>
                        ) : (
                          (row.sourceTitle ?? row.documentId ?? strings.conversations.trace.none)
                        )}
                      </TableCell>
                      <TableCell className="min-w-0 whitespace-normal break-words text-muted-foreground">
                        {row.preview ?? strings.conversations.trace.none}
                        {row.vectorRank !== undefined || row.keywordRank !== undefined ? (
                          <p className="mt-1 text-xs">
                            {row.vectorRank === null || row.vectorRank === undefined
                              ? 'No semantic match'
                              : `Semantic rank ${String(row.vectorRank)}`}
                            {' · '}
                            {row.keywordRank === null || row.keywordRank === undefined
                              ? 'No keyword match'
                              : `Keyword rank ${String(row.keywordRank)}`}
                          </p>
                        ) : null}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          </>
        )}
      </section>

      <details className="rounded-lg border border-border p-4">
        <summary className="cursor-pointer text-sm font-semibold">
          {strings.conversations.trace.snapshot}
        </summary>
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="mt-2"
          onClick={() => {
            try {
              void navigator.clipboard
                .writeText(JSON.stringify(trace.requestSnapshot, null, 2))
                .then(() => {
                  setCopied(true);
                })
                .catch(() => undefined);
            } catch {
              // Clipboard access can be denied; the snapshot stays visible to copy by hand.
            }
          }}
        >
          {copied ? strings.conversations.trace.copied : strings.conversations.trace.copy}
        </Button>
        <pre className="max-h-64 overflow-auto rounded-md bg-muted p-3 text-xs">
          {JSON.stringify(trace.requestSnapshot, null, 2)}
        </pre>
      </details>
    </div>
  );
}

/** The replay drawer behind an AI message (spec §17.8). */
export function TraceDrawer({ workspaceId, traceId }: { workspaceId: string; traceId: string }) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLElement>(null);
  const trace = useTrace(workspaceId, traceId, open);

  useEffect(() => {
    if (!open) return;
    const triggerElement = trigger.current;
    dialog.current?.querySelector<HTMLElement>('button')?.focus();
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setOpen(false);
        return;
      }
      if (event.key !== 'Tab') return;
      const root = dialog.current;
      if (root === null) return;
      const focusable = [
        ...root.querySelectorAll<HTMLElement>(
          'button:not([disabled]), a[href], input:not([disabled]), textarea:not([disabled]), summary',
        ),
      ];
      const first = focusable[0];
      const last = focusable.at(-1);
      if (event.shiftKey && document.activeElement === first && last !== undefined) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last && first !== undefined) {
        event.preventDefault();
        first.focus();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      triggerElement?.focus();
    };
  }, [open]);

  return (
    <>
      <Button
        ref={trigger}
        variant="link"
        size="xs"
        className="px-0"
        onClick={() => {
          setOpen(true);
        }}
      >
        {strings.conversations.trace.title}
      </Button>
      {open ? (
        <div className="fixed inset-0 z-50 flex justify-end">
          <button
            type="button"
            aria-label={strings.conversations.trace.close}
            className="absolute inset-0 bg-black/40"
            onClick={() => {
              setOpen(false);
            }}
          />
          <section
            ref={dialog}
            role="dialog"
            aria-modal="true"
            aria-label={strings.conversations.trace.title}
            className="relative flex h-[100dvh] w-full flex-col overflow-hidden bg-background shadow-xl md:w-[min(72vw,72rem)]"
          >
            <header className="sticky top-0 z-10 flex shrink-0 items-start justify-between gap-6 border-b border-border bg-background px-6 py-5 lg:px-8">
              <div>
                <h2 className="text-xl font-semibold tracking-tight">
                  {strings.conversations.trace.title}
                </h2>
                <p className="mt-1 text-sm text-muted-foreground">
                  {trace.data === undefined
                    ? traceId
                    : new Date(trace.data.createdAt).toLocaleString()}
                </p>
              </div>
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  setOpen(false);
                }}
              >
                {strings.conversations.trace.close}
              </Button>
            </header>
            <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-6 py-6 lg:px-8 lg:py-8">
              <FormAlert message={errorMessage(trace.error)} />
              {trace.isLoading ? <p role="status">{strings.app.loading}</p> : null}
              {trace.data === undefined ? null : <Details trace={trace.data} />}
            </div>
          </section>
        </div>
      ) : null}
    </>
  );
}
