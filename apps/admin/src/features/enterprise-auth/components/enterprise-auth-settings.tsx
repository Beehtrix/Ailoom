// SPDX-License-Identifier: AGPL-3.0-only
import { useState } from 'react';

import { FormAlert } from '@/components/form-alert';
import { RoleGate, hasRole, useWorkspaceRole } from '@/components/role-gate';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { PrivateEgressSettings } from '@/features/private-egress/private-egress-settings';
import { errorMessage } from '@/lib/error-message';
import { strings } from '@/strings';

import { useEnterpriseAuth, useRotateScimToken, useSaveSsoConfig } from '../api';

const exampleConfig = JSON.stringify(
  {
    provider: 'oidc',
    enabled: false,
    issuer: 'https://id.example.com/tenant',
    clientId: 'ailoom-support',
    clientSecret: 'replace-with-client-secret',
    roleClaim: 'groups',
    allowedDomains: ['example.com'],
    roleMapping: { 'support-admins': 'admin', 'support-agents': 'agent' },
  },
  null,
  2,
);

export function EnterpriseAuthSettings({ workspaceId }: { workspaceId: string }) {
  const query = useEnterpriseAuth(workspaceId);
  const save = useSaveSsoConfig(workspaceId);
  const rotate = useRotateScimToken(workspaceId);
  const canEdit = hasRole(useWorkspaceRole(), 'admin');
  const [config, setConfig] = useState(exampleConfig);
  const [token, setToken] = useState<string | null>(null);
  const [jsonError, setJsonError] = useState(false);

  if (query.isPending) return <Skeleton className="h-64 w-full max-w-3xl" />;
  if (query.isError) return <FormAlert message={errorMessage(query.error)} />;

  const sso = query.data.sso;
  const enabled = sso['enabled'] === true;
  const provider = sso['provider'] === 'saml' ? 'saml' : 'oidc';
  const slug = /\/w\/([^/]+)/.exec(window.location.pathname)?.[1];
  const loginUrl = `${window.location.origin}/api/v1/sso/${slug ?? '<workspace-slug>'}/login`;

  return (
    <div className="max-w-3xl space-y-8">
      <div>
        <h2 className="text-xl font-semibold">{strings.enterpriseAuth.title}</h2>
        <p className="mt-1 text-sm text-muted-foreground">{strings.enterpriseAuth.intro}</p>
      </div>
      <section className="form-section space-y-4" aria-labelledby="enterprise-sso-title">
        <div>
          <h3 id="enterprise-sso-title" className="text-lg font-medium">
            {strings.enterpriseAuth.ssoTitle}
          </h3>
          <p className="text-sm text-muted-foreground">{strings.enterpriseAuth.ssoHelp}</p>
          {sso['configured'] === true ? (
            <p className="mt-2 text-sm" role="status">
              {enabled ? strings.enterpriseAuth.enabled : strings.enterpriseAuth.disabled} ·{' '}
              {provider.toUpperCase()}
            </p>
          ) : null}
          {sso['configured'] === true ? (
            <p className="mt-2 text-sm">
              {strings.enterpriseAuth.loginUrl}: <code>{loginUrl}</code>
            </p>
          ) : null}
        </div>
        <form
          className="space-y-3"
          onSubmit={(event) => {
            event.preventDefault();
            let parsed: unknown;
            try {
              parsed = JSON.parse(config) as unknown;
            } catch {
              setJsonError(true);
              return;
            }
            setJsonError(false);
            save.mutate(parsed);
          }}
        >
          <Label htmlFor="enterprise-sso-config">{strings.enterpriseAuth.configLabel}</Label>
          <textarea
            id="enterprise-sso-config"
            className="min-h-72 w-full rounded-md border border-input bg-transparent px-3 py-2 font-mono text-xs"
            value={config}
            disabled={!canEdit || save.isPending}
            spellCheck={false}
            onChange={(event) => {
              setConfig(event.target.value);
            }}
          />
          <FormAlert
            message={jsonError ? strings.enterpriseAuth.invalidJson : errorMessage(save.error)}
          />
          {save.isSuccess ? <p role="status">{strings.enterpriseAuth.configSaved}</p> : null}
          <RoleGate min="admin">
            <Button type="submit" disabled={save.isPending}>
              {strings.enterpriseAuth.save}
            </Button>
          </RoleGate>
        </form>
      </section>
      <section className="form-section space-y-4" aria-labelledby="enterprise-scim-title">
        <div>
          <h3 id="enterprise-scim-title" className="text-lg font-medium">
            {strings.enterpriseAuth.scimTitle}
          </h3>
          <p className="text-sm text-muted-foreground">{strings.enterpriseAuth.scimHelp}</p>
          <p className="mt-2 text-sm" role="status">
            {query.data.scim.configured
              ? `${strings.enterpriseAuth.tokenConfigured} · …${query.data.scim.suffix ?? ''}`
              : strings.enterpriseAuth.tokenMissing}
          </p>
        </div>
        {token !== null ? (
          <div className="rounded-md border border-warning bg-warning/10 p-3 text-sm" role="alert">
            <p>{strings.enterpriseAuth.tokenOnce}</p>
            <code className="mt-2 block break-all select-all">{token}</code>
          </div>
        ) : null}
        <FormAlert message={errorMessage(rotate.error)} />
        <RoleGate min="admin">
          <Button
            type="button"
            variant="outline"
            disabled={rotate.isPending || !canEdit}
            onClick={() => {
              setToken(null);
              rotate.mutate(undefined, {
                onSuccess: (result) => {
                  setToken(result.token);
                },
              });
            }}
          >
            {strings.enterpriseAuth.rotate}
          </Button>
        </RoleGate>
      </section>
      <PrivateEgressSettings workspaceId={workspaceId} />
    </div>
  );
}
