// SPDX-License-Identifier: AGPL-3.0-only
import { Link } from '@tanstack/react-router';
import { useState } from 'react';

import { FormAlert } from '@/components/form-alert';
import { NativeSelect } from '@/components/native-select';
import { hasRole, useWorkspaceRole } from '@/components/role-gate';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { errorMessage } from '@/lib/error-message';
import { strings } from '@/strings';
import {
  identityPublicJwkSchema,
  NO_ANSWER_BEHAVIORS,
  PII_REDACTION_CATEGORIES,
  type NoAnswerBehavior,
  type PiiRedactionCategory,
  type IdentityPublicJwk,
} from '@app/shared';

import { useModels } from '../../credentials/api';
import { useBot, useUpdateBot } from '../api';
import { normalizeOrigins } from '../origin';

export function BotBehaviorForm({ workspaceId, botId }: { workspaceId: string; botId: string }) {
  const isAdmin = hasRole(useWorkspaceRole(), 'admin');
  const bot = useBot(workspaceId, botId);
  const update = useUpdateBot(workspaceId, botId);

  const [origins, setOrigins] = useState<string | null>(null);
  const [originError, setOriginError] = useState<string | null>(null);
  const [identityIssuer, setIdentityIssuer] = useState<string | null>(null);
  const [identityJwk, setIdentityJwk] = useState<string | null>(null);
  const [identityError, setIdentityError] = useState<string | null>(null);
  const [noAnswer, setNoAnswer] = useState<NoAnswerBehavior | null>(null);
  const [fallbackMessage, setFallbackMessage] = useState<string | null>(null);
  const [handoffMessage, setHandoffMessage] = useState<string | null>(null);
  const [handoffEnabled, setHandoffEnabled] = useState<boolean | null>(null);
  const [allowAttachments, setAllowAttachments] = useState<boolean | null>(null);
  const [attachmentModelError, setAttachmentModelError] = useState(false);
  const [assistEnabled, setAssistEnabled] = useState<boolean | null>(null);
  const [summariesEnabled, setSummariesEnabled] = useState<boolean | null>(null);
  const [suggestionsEnabled, setSuggestionsEnabled] = useState<boolean | null>(null);
  const [rerankingEnabled, setRerankingEnabled] = useState<boolean | null>(null);
  const [queryRewritingEnabled, setQueryRewritingEnabled] = useState<boolean | null>(null);
  const [answerVerificationEnabled, setAnswerVerificationEnabled] = useState<boolean | null>(null);
  const [piiRedactionCategories, setPiiRedactionCategories] = useState<
    PiiRedactionCategory[] | null
  >(null);
  const [temperature, setTemperature] = useState<string | null>(null);
  const [maxOutputTokens, setMaxOutputTokens] = useState<string | null>(null);
  const [dailySpendCap, setDailySpendCap] = useState<string | null>(null);
  const [monthlySpendCap, setMonthlySpendCap] = useState<string | null>(null);

  const data = bot.data;
  const primaryModels = useModels(
    workspaceId,
    data?.chatCredentialId ?? '',
    isAdmin && data !== undefined,
  );
  const fallbackModels = useModels(
    workspaceId,
    data?.fallbackChatCredentialId ?? '',
    isAdmin &&
      data?.fallbackChatCredentialId !== undefined &&
      data.fallbackChatCredentialId !== null,
  );
  const economyModels = useModels(
    workspaceId,
    data?.economyChatCredentialId ?? '',
    isAdmin && data?.economyChatCredentialId !== undefined && data.economyChatCredentialId !== null,
  );

  if (bot.isError) return <FormAlert message={errorMessage(bot.error)} />;
  if (data === undefined) return <Skeleton className="h-24 w-full" />;

  const supportsVision = (
    models: typeof primaryModels.data,
    credentialId: string | null,
    modelId: string | null,
  ): boolean => {
    if (credentialId === null || modelId === null) return true;
    return (
      models?.some(
        (model) => model.kind === 'chat' && model.id === modelId && model.supportsVision === true,
      ) ?? false
    );
  };
  const attachmentModelsCompatible =
    supportsVision(primaryModels.data, data.chatCredentialId, data.chatModel) &&
    supportsVision(fallbackModels.data, data.fallbackChatCredentialId, data.fallbackChatModel) &&
    supportsVision(
      economyModels.data,
      data.economyChatCredentialId ?? null,
      data.economyChatModel ?? null,
    );
  const attachmentModelsPending =
    primaryModels.isPending ||
    (data.fallbackChatCredentialId !== null && fallbackModels.isPending) ||
    (data.economyChatCredentialId !== undefined &&
      data.economyChatCredentialId !== null &&
      economyModels.isPending);

  const originLines = origins ?? data.allowedOrigins.join('\n');

  return (
    <form
      className="max-w-3xl space-y-6"
      onSubmit={(event) => {
        event.preventDefault();
        const normalized = normalizeOrigins(originLines.split('\n'));
        if ('error' in normalized) {
          setOriginError(normalized.error);
          return;
        }
        setOriginError(null);
        let publicJwk: IdentityPublicJwk | null = null;
        const jwkText =
          identityJwk ??
          (data.identityPublicJwk === null || data.identityPublicJwk === undefined
            ? ''
            : JSON.stringify(data.identityPublicJwk, null, 2));
        if (jwkText.trim() !== '') {
          let candidate: unknown;
          try {
            candidate = JSON.parse(jwkText);
          } catch {
            setIdentityError('Enter a valid JSON public JWK.');
            return;
          }
          const parsedJwk = identityPublicJwkSchema.safeParse(candidate);
          if (!parsedJwk.success) {
            setIdentityError('Use an Ed25519 public JWK with kty, crv, and x fields.');
            return;
          }
          publicJwk = parsedJwk.data;
        }
        const issuer = identityIssuer ?? data.identityIssuer ?? '';
        if ((issuer.trim() === '') !== (publicJwk === null)) {
          setIdentityError('Set both the assertion issuer and public key, or clear both.');
          return;
        }
        setIdentityError(null);
        if ((allowAttachments ?? data.allowAttachments) && !attachmentModelsCompatible) {
          setAttachmentModelError(true);
          return;
        }
        setAttachmentModelError(false);
        update.mutate({
          allowedOrigins: normalized.values,
          noAnswerBehavior: noAnswer ?? data.noAnswerBehavior,
          fallbackMessage: fallbackMessage ?? data.fallbackMessage,
          handoffMessage: handoffMessage ?? data.handoffMessage,
          handoffEnabled: handoffEnabled ?? data.handoffEnabled,
          allowAttachments: allowAttachments ?? data.allowAttachments,
          agentAssistEnabled: assistEnabled ?? data.agentAssistEnabled,
          automaticHandoffSummaries: summariesEnabled ?? data.automaticHandoffSummaries,
          suggestedRepliesEnabled: suggestionsEnabled ?? data.suggestedRepliesEnabled,
          rerankingEnabled: rerankingEnabled ?? data.rerankingEnabled,
          queryRewritingEnabled: queryRewritingEnabled ?? data.queryRewritingEnabled,
          answerVerificationEnabled: answerVerificationEnabled ?? data.answerVerificationEnabled,
          piiRedactionCategories: piiRedactionCategories ?? data.piiRedactionCategories,
          identityIssuer: issuer.trim() === '' ? null : issuer.trim(),
          identityPublicJwk: publicJwk,
          temperature: Number(temperature ?? data.temperature),
          maxOutputTokens: Number(maxOutputTokens ?? data.maxOutputTokens),
          dailySpendCapUsd:
            dailySpendCap === null
              ? data.dailySpendCapUsd === undefined || data.dailySpendCapUsd === null
                ? null
                : Number(data.dailySpendCapUsd)
              : dailySpendCap.trim() === ''
                ? null
                : Number(dailySpendCap),
          monthlySpendCapUsd:
            monthlySpendCap === null
              ? data.monthlySpendCapUsd === null
                ? null
                : Number(data.monthlySpendCapUsd)
              : monthlySpendCap.trim() === ''
                ? null
                : Number(monthlySpendCap),
        });
      }}
    >
      <header className="space-y-2">
        <h2 className="page-heading">Behavior and privacy</h2>
        <p className="page-description">
          Control how this bot answers, handles sensitive data, and uses your budget.
        </p>
      </header>

      <section className="form-section space-y-4">
        <h3 className="form-section-heading">Website access</h3>
        <div className="space-y-2">
          <Label htmlFor="bot-origins">{strings.bots.origins}</Label>
          <textarea
            id="bot-origins"
            className="min-h-24 w-full rounded-md border p-2 text-sm"
            value={originLines}
            disabled={!isAdmin}
            onChange={(event) => {
              setOrigins(event.target.value);
            }}
          />
          <p className="text-xs text-muted-foreground">{strings.bots.originsHint}</p>
          {originError === null ? null : <p className="text-sm text-destructive">{originError}</p>}
        </div>
      </section>

      <section className="form-section space-y-4">
        <h3 className="form-section-heading">Verified visitor identity</h3>
        <p className="text-sm text-muted-foreground">
          Verify signed identity assertions from your server. Keep the matching private key on your
          server; AiLoom stores only this public key. Assertions must expire within two minutes and
          include a unique jti, with aud set to this bot&apos;s widget key and workspace ID.
        </p>
        <div className="space-y-2">
          <Label htmlFor="bot-identity-issuer">Assertion issuer</Label>
          <Input
            id="bot-identity-issuer"
            type="url"
            placeholder="https://app.example.com"
            value={identityIssuer ?? data.identityIssuer ?? ''}
            disabled={!isAdmin}
            onChange={(event) => {
              setIdentityIssuer(event.target.value);
            }}
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor="bot-identity-jwk">Ed25519 public JWK</Label>
          <textarea
            id="bot-identity-jwk"
            className="min-h-28 w-full rounded-md border p-2 font-mono text-xs"
            value={
              identityJwk ??
              (data.identityPublicJwk === null || data.identityPublicJwk === undefined
                ? ''
                : JSON.stringify(data.identityPublicJwk, null, 2))
            }
            disabled={!isAdmin}
            onChange={(event) => {
              setIdentityJwk(event.target.value);
            }}
          />
          {identityError === null ? null : (
            <p className="text-sm text-destructive">{identityError}</p>
          )}
        </div>
      </section>

      <section className="form-section space-y-5">
        <h3 className="form-section-heading">Answers and handoff</h3>
        <div className="space-y-2">
          <Label htmlFor="bot-no-answer">{strings.bots.noAnswer}</Label>
          <NativeSelect
            id="bot-no-answer"
            value={noAnswer ?? data.noAnswerBehavior}
            disabled={!isAdmin}
            onChange={(event) => {
              const value = event.target.value;
              if ((NO_ANSWER_BEHAVIORS as readonly string[]).includes(value)) {
                setNoAnswer(value as NoAnswerBehavior);
              }
            }}
          >
            {NO_ANSWER_BEHAVIORS.map((behavior) => (
              <option key={behavior} value={behavior}>
                {strings.bots.noAnswerBehaviors[behavior]}
              </option>
            ))}
          </NativeSelect>
        </div>

        <div className="space-y-2">
          <Label htmlFor="bot-fallback">{strings.bots.fallbackMessage}</Label>
          <Input
            id="bot-fallback"
            value={fallbackMessage ?? data.fallbackMessage}
            maxLength={1000}
            disabled={!isAdmin}
            onChange={(event) => {
              setFallbackMessage(event.target.value);
            }}
          />
        </div>

        <div className="space-y-2">
          <Label htmlFor="bot-handoff">{strings.bots.handoffMessage}</Label>
          <Input
            id="bot-handoff"
            value={handoffMessage ?? data.handoffMessage}
            maxLength={1000}
            disabled={!isAdmin}
            onChange={(event) => {
              setHandoffMessage(event.target.value);
            }}
          />
        </div>

        <label className="flex min-h-11 items-start gap-3 py-2 text-sm leading-6">
          <input
            type="checkbox"
            checked={handoffEnabled ?? data.handoffEnabled}
            disabled={!isAdmin}
            onChange={(event) => {
              setHandoffEnabled(event.target.checked);
            }}
          />
          {strings.bots.handoffEnabled}
        </label>
        <label className="flex min-h-11 items-start gap-3 py-2 text-sm leading-6">
          <input
            type="checkbox"
            checked={allowAttachments ?? data.allowAttachments}
            disabled={
              !isAdmin ||
              attachmentModelsPending ||
              (!(allowAttachments ?? data.allowAttachments) && !attachmentModelsCompatible)
            }
            onChange={(event) => {
              setAllowAttachments(event.target.checked);
              setAttachmentModelError(false);
            }}
          />
          Allow visitors to attach files
        </label>
        <p className="ml-7 text-xs text-muted-foreground">
          Attachments require a vision-capable primary model and any configured fallback or economy
          model.
          {attachmentModelsPending
            ? ' Checking the configured models…'
            : !attachmentModelsCompatible
              ? ' Change to compatible models in the model settings first.'
              : ''}
        </p>
        {attachmentModelError ? (
          <FormAlert message="Visitor attachments are unavailable with the configured chat models." />
        ) : null}
      </section>

      <fieldset className="form-section space-y-4">
        <legend className="form-section-heading">{strings.bots.agentAssistTitle}</legend>
        <p className="text-xs text-muted-foreground">{strings.bots.agentAssistDisclosure}</p>
        <label className="flex min-h-11 items-start gap-3 py-2 text-sm leading-6">
          <input
            type="checkbox"
            checked={assistEnabled ?? data.agentAssistEnabled}
            disabled={!isAdmin}
            onChange={(event) => {
              setAssistEnabled(event.target.checked);
            }}
          />
          {strings.bots.agentAssistEnabled}
        </label>
        <label className="flex min-h-11 items-start gap-3 py-2 text-sm leading-6">
          <input
            type="checkbox"
            checked={summariesEnabled ?? data.automaticHandoffSummaries}
            disabled={!isAdmin || !(assistEnabled ?? data.agentAssistEnabled)}
            onChange={(event) => {
              setSummariesEnabled(event.target.checked);
            }}
          />
          {strings.bots.handoffSummaries}
        </label>
        <label className="flex min-h-11 items-start gap-3 py-2 text-sm leading-6">
          <input
            type="checkbox"
            checked={suggestionsEnabled ?? data.suggestedRepliesEnabled}
            disabled={!isAdmin || !(assistEnabled ?? data.agentAssistEnabled)}
            onChange={(event) => {
              setSuggestionsEnabled(event.target.checked);
            }}
          />
          {strings.bots.suggestedReplies}
        </label>
      </fieldset>

      <fieldset className="form-section space-y-4">
        <legend className="form-section-heading">Retrieval quality</legend>
        <label className="flex min-h-11 items-start gap-3 py-2 text-sm leading-6">
          <input
            type="checkbox"
            checked={rerankingEnabled ?? data.rerankingEnabled}
            disabled={!isAdmin}
            onChange={(event) => {
              setRerankingEnabled(event.target.checked);
            }}
          />
          Rerank hybrid search results
        </label>
        <p className="text-xs text-muted-foreground">
          When Hybrid search is active, the API scores its top matches locally. This setting can be
          disabled here at any time. If model files are missing or inference fails, the original
          search order is used.
        </p>
        <label className="flex min-h-11 items-start gap-3 py-2 text-sm leading-6">
          <input
            type="checkbox"
            checked={queryRewritingEnabled ?? data.queryRewritingEnabled}
            disabled={!isAdmin}
            onChange={(event) => {
              setQueryRewritingEnabled(event.target.checked);
            }}
          />
          Rewrite follow-up questions before search
        </label>
        <p className="text-xs text-muted-foreground">
          Off by default. When enabled, the configured chat provider receives up to two recent
          visitor messages after basic email, phone, and long-number redaction. Privacy categories
          selected below also apply across model requests. The rewrite request is used only to form
          a search query and is not saved in traces. A timeout or invalid result keeps the original
          search query. Provider usage may add cost.
        </p>
        <label className="flex min-h-11 items-start gap-3 py-2 text-sm leading-6">
          <input
            type="checkbox"
            checked={answerVerificationEnabled ?? data.answerVerificationEnabled}
            disabled={!isAdmin}
            onChange={(event) => {
              setAnswerVerificationEnabled(event.target.checked);
            }}
          />
          Verify answer support before showing it
        </label>
        <p className="text-xs text-muted-foreground">
          Off by default. When enabled, the configured chat provider checks the draft against the
          knowledge passages and visitor-visible tool results. The draft is held until it passes. If
          the check rejects the answer or cannot complete, the bot uses its configured no-answer
          behavior. This adds provider cost and response time.
        </p>
      </fieldset>

      <fieldset className="form-section space-y-4">
        <legend className="form-section-heading">Privacy and data sharing</legend>
        <p className="text-xs text-muted-foreground">
          Selected values are replaced before transcript storage and before text is sent to AI
          providers or configured tools. This also applies to older conversation history. Redaction
          is automatic and cannot be reversed.
        </p>
        {PII_REDACTION_CATEGORIES.map((category) => {
          const selected = piiRedactionCategories ?? data.piiRedactionCategories;
          const labels: Record<PiiRedactionCategory, string> = {
            email: 'Email addresses',
            phone: 'Phone numbers',
            payment_card: 'Payment card numbers',
            credentials: 'Passwords, API keys, and access tokens',
          };
          return (
            <label
              key={category}
              className="flex min-h-11 items-start gap-3 py-2 text-sm leading-6"
            >
              <input
                type="checkbox"
                checked={selected.includes(category)}
                disabled={!isAdmin}
                onChange={(event) => {
                  setPiiRedactionCategories(
                    event.target.checked
                      ? [...selected, category]
                      : selected.filter((value) => value !== category),
                  );
                }}
              />
              {labels[category]}
            </label>
          );
        })}
        <p className="text-xs text-muted-foreground">
          Detection covers common formats and can miss obfuscated or unusual values. Existing stored
          messages are not rewritten; they are redacted whenever included in an AI or tool request.
        </p>
      </fieldset>

      <div className="grid gap-5 sm:grid-cols-2">
        <div className="space-y-2">
          <Label htmlFor="bot-temperature">{strings.bots.temperature}</Label>
          <Input
            id="bot-temperature"
            type="number"
            step="0.1"
            min="0"
            max="1"
            value={temperature ?? String(data.temperature)}
            disabled={!isAdmin}
            onChange={(event) => {
              setTemperature(event.target.value);
            }}
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor="bot-max-tokens">{strings.bots.maxOutputTokens}</Label>
          <Input
            id="bot-max-tokens"
            type="number"
            min="64"
            max="4000"
            value={maxOutputTokens ?? String(data.maxOutputTokens)}
            disabled={!isAdmin}
            onChange={(event) => {
              setMaxOutputTokens(event.target.value);
            }}
          />
        </div>
      </div>

      <fieldset className="form-section space-y-4">
        <legend className="form-section-heading">Usage budget</legend>
        <div className="grid gap-5 sm:grid-cols-2">
          <div className="space-y-2">
            <Label htmlFor="bot-daily-spend-cap">{strings.bots.dailySpendCap}</Label>
            <Input
              id="bot-daily-spend-cap"
              type="number"
              min="0"
              max="1000000"
              step="0.01"
              value={dailySpendCap ?? data.dailySpendCapUsd ?? ''}
              disabled={!isAdmin}
              onChange={(event) => {
                setDailySpendCap(event.target.value);
              }}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="bot-monthly-spend-cap">{strings.bots.monthlySpendCap}</Label>
            <Input
              id="bot-monthly-spend-cap"
              type="number"
              min="0"
              max="1000000"
              step="0.01"
              value={monthlySpendCap ?? data.monthlySpendCapUsd ?? ''}
              disabled={!isAdmin}
              onChange={(event) => {
                setMonthlySpendCap(event.target.value);
              }}
            />
          </div>
        </div>
        <p className="text-xs text-muted-foreground">{strings.bots.spendCapHint}</p>
      </fieldset>

      <Link
        to="/w/$workspaceId/bots/$botId/knowledge/test"
        params={{ workspaceId, botId }}
        className="text-sm text-highlight underline-offset-4 hover:underline"
      >
        {strings.knowledge.testRetrieval}
      </Link>

      <FormAlert message={errorMessage(update.error)} />

      <div className="form-actions">
        <Button type="submit" disabled={!isAdmin || update.isPending}>
          {strings.bots.save}
        </Button>
        {update.isSuccess ? (
          <span className="text-sm text-muted-foreground">{strings.bots.saved}</span>
        ) : null}
      </div>
    </form>
  );
}
