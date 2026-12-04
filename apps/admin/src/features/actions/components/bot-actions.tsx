// SPDX-License-Identifier: AGPL-3.0-only
import { useMemo, useState } from 'react';

import { ConfirmDialog } from '@/components/confirm-dialog';
import { FormAlert } from '@/components/form-alert';
import { hasRole, useWorkspaceRole } from '@/components/role-gate';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { errorMessage } from '@/lib/error-message';
import { strings } from '@/strings';
import {
  createBotActionSchema,
  testBotActionRequestSchema,
  type BotActionDto,
  type BotActionConfig,
} from '@app/shared';

import {
  useBotActions,
  useDeleteBotAction,
  useSaveBotAction,
  useSetWorkspaceActionControl,
  useTestBotAction,
  useWorkspaceActionControl,
} from '../api';

const actionStrings = strings.actions;
const ACTION_TEMPLATES = {
  ecommerce_order_change: {
    label: actionStrings.templates.ecommerceOrderChange,
    config: actionStrings.sampleConfig,
    test: actionStrings.sampleTest,
  },
  saas_account_change: {
    label: actionStrings.templates.saasAccountChange,
    config: actionStrings.saasAccountConfig,
    test: actionStrings.saasAccountTest,
  },
} as const;
type ActionTemplate = keyof typeof ACTION_TEMPLATES;
const actionMetadata = new Set([
  'id',
  'botId',
  'version',
  'hasAuth',
  'createdAt',
  'updatedAt',
  'testedAt',
]);

function actionDefinition(action: BotActionDto): BotActionConfig {
  return Object.fromEntries(
    Object.entries(action).filter(([key]) => !actionMetadata.has(key)),
  ) as BotActionConfig;
}

function formatDefinition(value: unknown): string {
  return JSON.stringify(value, null, 2);
}

export function BotActions({ workspaceId, botId }: { workspaceId: string; botId: string }) {
  const isAdmin = hasRole(useWorkspaceRole(), 'admin');
  const query = useBotActions(workspaceId, botId);
  const control = useWorkspaceActionControl(workspaceId);
  const save = useSaveBotAction(workspaceId, botId);
  const remove = useDeleteBotAction(workspaceId, botId);
  const test = useTestBotAction(workspaceId, botId);
  const setControl = useSetWorkspaceActionControl(workspaceId);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [template, setTemplate] = useState<ActionTemplate>('ecommerce_order_change');
  const [definitionText, setDefinitionText] = useState(() =>
    formatDefinition(actionStrings.sampleConfig),
  );
  const [testText, setTestText] = useState(() => formatDefinition(actionStrings.sampleTest));
  const [authToken, setAuthToken] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [testPassed, setTestPassed] = useState(false);
  const selected = useMemo(
    () => query.data?.find((action) => action.id === selectedId),
    [query.data, selectedId],
  );
  const savedText = selected === undefined ? null : formatDefinition(actionDefinition(selected));
  const dirty = selectedId === null || savedText !== definitionText;
  const hasUnsavedChanges =
    selectedId === null
      ? definitionText !== formatDefinition(actionStrings.sampleConfig) ||
        testText !== formatDefinition(actionStrings.sampleTest)
      : savedText !== definitionText;

  const parsedConfig = useMemo(() => {
    try {
      return createBotActionSchema.safeParse(JSON.parse(definitionText));
    } catch {
      return null;
    }
  }, [definitionText]);

  if (query.isError) return <FormAlert message={errorMessage(query.error)} />;
  if (control.isError) return <FormAlert message={errorMessage(control.error)} />;
  if (query.isPending || control.isPending) return <Skeleton className="h-40 w-full" />;

  const reset = () => {
    setSelectedId(null);
    setTemplate('ecommerce_order_change');
    setDefinitionText(formatDefinition(actionStrings.sampleConfig));
    setTestText(formatDefinition(actionStrings.sampleTest));
    setAuthToken('');
    setFormError(null);
    setTestPassed(false);
  };
  const choose = (action: BotActionDto) => {
    setSelectedId(action.id);
    setDefinitionText(formatDefinition(actionDefinition(action)));
    setAuthToken('');
    setFormError(null);
    setTestPassed(false);
  };
  const submit = async (event: React.SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();
    setFormError(null);
    try {
      const definition = createBotActionSchema.parse(JSON.parse(definitionText));
      const request = {
        ...definition,
        ...(authToken === '' ? {} : { authToken }),
      };
      const saved = await save.mutateAsync({
        ...(selectedId === null ? {} : { id: selectedId }),
        definition: request,
      });
      setSelectedId(saved.id);
      setDefinitionText(formatDefinition(actionDefinition(saved)));
      setAuthToken('');
      setTestPassed(false);
    } catch (error) {
      setFormError(error instanceof Error ? error.message : actionStrings.failure);
    }
  };
  const runTest = async () => {
    if (selectedId === null || dirty) {
      setFormError(actionStrings.dirty);
      return;
    }
    setFormError(null);
    try {
      const body = testBotActionRequestSchema.parse({
        ...JSON.parse(testText),
        ...(authToken === '' ? {} : { authToken }),
      });
      await test.mutateAsync({ id: selectedId, body });
      setAuthToken('');
      setTestPassed(true);
    } catch (error) {
      setTestPassed(false);
      setFormError(error instanceof Error ? error.message : actionStrings.failure);
    }
  };
  const toggleAction = (enabled: boolean) => {
    if (parsedConfig?.success !== true) return;
    setDefinitionText(formatDefinition({ ...parsedConfig.data, enabled }));
    setTestPassed(false);
  };

  return (
    <div className="grid items-start gap-8 2xl:grid-cols-[minmax(14rem,0.65fr)_minmax(0,1.65fr)]">
      <aside className="min-w-0 space-y-4 2xl:sticky 2xl:top-36">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h2 className="form-section-heading">{actionStrings.title}</h2>
            <p className="text-sm text-muted-foreground">{actionStrings.intro}</p>
          </div>
          {hasUnsavedChanges ? (
            <ConfirmDialog
              trigger={
                <Button type="button" variant="outline" size="sm" disabled={!isAdmin}>
                  {actionStrings.new}
                </Button>
              }
              title={actionStrings.discardTitle}
              description={actionStrings.discardDescription}
              confirmLabel={actionStrings.discardChanges}
              destructive={false}
              error={null}
              pending={false}
              onConfirm={(close) => {
                close();
                reset();
              }}
            />
          ) : (
            <Button type="button" variant="outline" size="sm" disabled={!isAdmin} onClick={reset}>
              {actionStrings.new}
            </Button>
          )}
        </div>
        <section className="rounded-md border p-4">
          <label className="flex items-start gap-3 text-sm font-medium">
            <input
              aria-label={actionStrings.workspaceSwitch}
              className="mt-1 size-4 accent-primary"
              type="checkbox"
              checked={control.data.enabled}
              disabled={!isAdmin || setControl.isPending}
              onChange={(event) => {
                setControl.mutate(event.target.checked);
              }}
            />
            <span>
              {actionStrings.workspaceSwitch}
              <span className="mt-1 block text-xs font-normal text-muted-foreground">
                {actionStrings.workspaceHelp}
              </span>
            </span>
          </label>
        </section>
        {query.data.length === 0 ? (
          <p className="empty-state text-sm text-muted-foreground">{actionStrings.empty}</p>
        ) : (
          <ul className="space-y-2">
            {query.data.map((action) => (
              <li key={action.id}>
                <button
                  type="button"
                  onClick={() => {
                    choose(action);
                  }}
                  className={
                    'w-full rounded-md border p-3 text-left ' +
                    (selectedId === action.id ? 'border-ring bg-secondary' : 'hover:bg-muted/50')
                  }
                >
                  <span className="flex items-center justify-between gap-2">
                    <span className="break-all text-sm font-medium">{action.name}</span>
                    <span className="text-xs text-muted-foreground">
                      {actionStrings.version(action.version)} ·{' '}
                      {action.enabled ? actionStrings.enabled : actionStrings.disabled}
                    </span>
                  </span>
                  <span className="mt-1 block text-xs text-muted-foreground">
                    {action.description}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </aside>

      <form className="min-w-0 space-y-6" onSubmit={(event) => void submit(event)}>
        <FormAlert message={formError} />
        <FormAlert message={save.error === null ? null : errorMessage(save.error)} />
        <FormAlert message={test.error === null ? null : errorMessage(test.error)} />
        <section className="space-y-3">
          <h3 className="form-section-heading">{actionStrings.config}</h3>
          <p className="text-sm text-muted-foreground">{actionStrings.configHelp}</p>
          {selectedId === null ? (
            <label className="block max-w-md space-y-1 text-sm">
              <span>{actionStrings.starterTemplate}</span>
              <select
                aria-label={actionStrings.starterTemplate}
                className="h-10 w-full rounded-md border border-input bg-background px-3"
                value={template}
                onChange={(event) => {
                  const next = event.target.value as ActionTemplate;
                  const starter = ACTION_TEMPLATES[next];
                  setTemplate(next);
                  setDefinitionText(formatDefinition(starter.config));
                  setTestText(formatDefinition(starter.test));
                  setAuthToken('');
                  setTestPassed(false);
                  setFormError(null);
                }}
              >
                {Object.entries(ACTION_TEMPLATES).map(([key, starter]) => (
                  <option key={key} value={key}>
                    {starter.label}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          <Label htmlFor="action-definition">{actionStrings.config}</Label>
          <textarea
            id="action-definition"
            aria-label={actionStrings.config}
            className="min-h-[30rem] w-full rounded-md border border-input bg-card p-3 font-mono text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            spellCheck={false}
            value={definitionText}
            onChange={(event) => {
              setDefinitionText(event.target.value);
              setTestPassed(false);
            }}
          />
          {parsedConfig?.success === true ? (
            <label className="flex items-center gap-2 text-sm">
              <input
                aria-label={actionStrings.enable}
                className="size-4 accent-primary"
                type="checkbox"
                checked={parsedConfig.data.enabled}
                disabled={
                  !isAdmin || selected?.testedAt === null || selected === undefined || dirty
                }
                onChange={(event) => {
                  toggleAction(event.target.checked);
                }}
              />
              {actionStrings.enable}
            </label>
          ) : null}
        </section>

        <section className="space-y-3 border-t pt-6">
          <h3 className="form-section-heading">{actionStrings.testData}</h3>
          <p className="text-sm text-muted-foreground">{actionStrings.testHelp}</p>
          <Label htmlFor="action-test-data">{actionStrings.testData}</Label>
          <textarea
            id="action-test-data"
            aria-label={actionStrings.testData}
            className="min-h-32 w-full rounded-md border border-input bg-card p-3 font-mono text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            spellCheck={false}
            value={testText}
            onChange={(event) => {
              setTestText(event.target.value);
              setTestPassed(false);
            }}
          />
          <div className="space-y-2">
            <Label htmlFor="action-token">{actionStrings.authToken}</Label>
            <Input
              id="action-token"
              aria-label={actionStrings.authToken}
              type="password"
              autoComplete="new-password"
              value={authToken}
              onChange={(event) => {
                setAuthToken(event.target.value);
              }}
            />
            <p className="text-xs text-muted-foreground">{actionStrings.authHelp}</p>
          </div>
          {selected?.testedAt === null || selected === undefined ? (
            <p className="text-xs text-muted-foreground">{actionStrings.notTested}</p>
          ) : (
            <p className="text-xs text-muted-foreground">
              {actionStrings.tested(new Date(selected.testedAt).toLocaleString())}
            </p>
          )}
          {testPassed ? (
            <p className="text-sm text-emerald-700">{actionStrings.testPassed}</p>
          ) : null}
        </section>

        <div className="flex flex-wrap gap-2 border-t pt-6">
          <Button
            type="submit"
            disabled={!isAdmin || save.isPending || parsedConfig?.success !== true}
          >
            {actionStrings.save}
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={!isAdmin || selectedId === null || dirty || test.isPending}
            onClick={() => void runTest()}
          >
            {test.isPending ? actionStrings.testing : actionStrings.test}
          </Button>
          {selected === undefined ? null : (
            <ConfirmDialog
              trigger={
                <Button type="button" variant="destructive" disabled={!isAdmin}>
                  {actionStrings.delete}
                </Button>
              }
              title={actionStrings.archiveTitle(selected.name)}
              description={actionStrings.archiveDescription}
              confirmLabel={actionStrings.confirmArchive}
              error={remove.error === null ? null : errorMessage(remove.error)}
              pending={remove.isPending}
              onConfirm={(close) => {
                remove.mutate(selected.id, {
                  onSuccess: () => {
                    close();
                    reset();
                  },
                });
              }}
            />
          )}
        </div>
      </form>
    </div>
  );
}
