// SPDX-License-Identifier: AGPL-3.0-only
import { FormAlert } from '@/components/form-alert';
import { Button } from '@/components/ui/button';
import { errorMessage } from '@/lib/error-message';
import { strings } from '@/strings';
import type { ProcedureRunDto } from '@app/shared';

import { useProcedureRunAction, useProcedureRuns } from '../api';

const procedureStrings = strings.procedures;
const terminalStatuses = new Set<ProcedureRunDto['status']>([
  'completed',
  'failed',
  'cancelled',
  'handed_off',
]);

export function ProcedureRunsPanel({
  workspaceId,
  conversationId,
  enabled,
}: {
  workspaceId: string;
  conversationId: string;
  enabled: boolean;
}) {
  const runs = useProcedureRuns(workspaceId, conversationId, enabled);
  const action = useProcedureRunAction(workspaceId, conversationId);
  if (!enabled) return null;
  if (runs.isPending) return <p className="text-sm text-muted-foreground">{strings.app.loading}</p>;
  if (runs.isError) return <FormAlert message={errorMessage(runs.error)} />;

  return (
    <section className="space-y-4 rounded-md border border-primary/25 bg-primary/[0.03] p-4 sm:p-5">
      <h2 className="ledger-heading">{procedureStrings.runsTitle}</h2>
      {runs.data.length === 0 ? (
        <p className="text-sm text-muted-foreground">{procedureStrings.noRuns}</p>
      ) : (
        runs.data.map((run) => {
          const active = !terminalStatuses.has(run.status);
          const entries = Object.entries(run.variables);
          return (
            <article key={run.id} className="space-y-3 border-t pt-4 first:border-0 first:pt-0">
              <header className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <p className="text-sm font-semibold">
                    {procedureStrings.run(run.procedureName, run.procedureVersion)}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {procedureStrings.currentStep(run.currentStep, run.stepType)} ·{' '}
                    {run.status.replaceAll('_', ' ')}
                  </p>
                </div>
                {run.pendingActionRunId === null ? null : (
                  <code className="text-xs text-muted-foreground">
                    Action {run.pendingActionRunId}
                  </code>
                )}
              </header>
              <dl className="grid gap-x-5 gap-y-2 text-sm sm:grid-cols-2">
                <div>
                  <dt className="text-xs text-muted-foreground">
                    {procedureStrings.verificationLabel}
                  </dt>
                  <dd>{run.verificationStatus.replaceAll('_', ' ')}</dd>
                </div>
                <div>
                  <dt className="text-xs text-muted-foreground">
                    {procedureStrings.deadlineLabel}
                  </dt>
                  <dd>{new Date(run.deadline).toLocaleString()}</dd>
                </div>
                {run.nextDueAt === null ? null : (
                  <div>
                    <dt className="text-xs text-muted-foreground">
                      {procedureStrings.nextDueLabel}
                    </dt>
                    <dd>{new Date(run.nextDueAt).toLocaleString()}</dd>
                  </div>
                )}
                <div>
                  <dt className="text-xs text-muted-foreground">{procedureStrings.policyLabel}</dt>
                  <dd>{procedureStrings.retriesLabel(run.retryCount, run.retryBudget)}</dd>
                </div>
                <div>
                  <dt className="text-xs text-muted-foreground">{procedureStrings.policyLabel}</dt>
                  <dd>{procedureStrings.followUpLabel(run.followUpEnabled)}</dd>
                </div>
                {run.outcome === null ? null : (
                  <div className="sm:col-span-2">
                    <dt className="text-xs text-muted-foreground">
                      {procedureStrings.outcomeLabel}
                    </dt>
                    <dd>{run.outcome.replaceAll('_', ' ')}</dd>
                  </div>
                )}
                {run.actionReceipt === undefined ? null : (
                  <div className="sm:col-span-2">
                    <dt className="text-xs text-muted-foreground">
                      {procedureStrings.evidenceLabel}
                    </dt>
                    <dd className="mt-1">
                      {run.actionReceipt.status} · read-back
                      {run.actionReceipt.upstreamStatus === null
                        ? ''
                        : ` · HTTP ${String(run.actionReceipt.upstreamStatus)}`}
                      {Object.keys(run.actionReceipt.result).length === 0 ? null : (
                        <pre className="mt-2 max-h-32 overflow-auto rounded border bg-muted/30 p-2 text-xs">
                          {JSON.stringify(run.actionReceipt.result, null, 2)}
                        </pre>
                      )}
                    </dd>
                  </div>
                )}
                {entries.length === 0 ? null : (
                  <div className="sm:col-span-2">
                    <dt className="text-xs text-muted-foreground">
                      {procedureStrings.variablesLabel}
                    </dt>
                    <dd className="mt-1 flex flex-wrap gap-x-4 gap-y-1">
                      {entries.map(([name, value]) => (
                        <span key={name}>
                          <span className="font-medium">{name}:</span> {String(value)}
                        </span>
                      ))}
                    </dd>
                  </div>
                )}
              </dl>
              <div className="flex flex-wrap gap-2">
                {run.status === 'waiting_approval' ? (
                  <>
                    <Button
                      type="button"
                      size="sm"
                      disabled={action.isPending}
                      onClick={() => {
                        action.mutate({ runId: run.id, action: 'approval', approved: true });
                      }}
                    >
                      {procedureStrings.approveRun}
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={action.isPending}
                      onClick={() => {
                        action.mutate({ runId: run.id, action: 'approval', approved: false });
                      }}
                    >
                      {procedureStrings.rejectRun}
                    </Button>
                  </>
                ) : null}
                {run.status === 'paused' || run.status === 'waiting_external' ? (
                  <Button
                    type="button"
                    size="sm"
                    disabled={action.isPending}
                    onClick={() => {
                      action.mutate({ runId: run.id, action: 'resume' });
                    }}
                  >
                    {procedureStrings.resumeRun}
                  </Button>
                ) : active && run.status !== 'waiting_approval' ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={action.isPending}
                    onClick={() => {
                      action.mutate({ runId: run.id, action: 'pause' });
                    }}
                  >
                    {procedureStrings.pauseRun}
                  </Button>
                ) : null}
                {active ? (
                  <>
                    <Button
                      type="button"
                      size="sm"
                      disabled={action.isPending}
                      onClick={() => {
                        action.mutate({ runId: run.id, action: 'complete' });
                      }}
                    >
                      {procedureStrings.completeRun}
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={action.isPending}
                      onClick={() => {
                        action.mutate({ runId: run.id, action: 'cancel' });
                      }}
                    >
                      {procedureStrings.cancelRun}
                    </Button>
                  </>
                ) : null}
              </div>
            </article>
          );
        })
      )}
      {action.error === null ? null : (
        <FormAlert message={errorMessage(action.error) ?? procedureStrings.actionFailure} />
      )}
    </section>
  );
}
