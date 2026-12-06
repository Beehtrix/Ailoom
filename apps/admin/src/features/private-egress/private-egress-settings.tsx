// SPDX-License-Identifier: AGPL-3.0-only
import { useState } from 'react';

import { FormAlert } from '@/components/form-alert';
import { RoleGate, hasRole, useWorkspaceRole } from '@/components/role-gate';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { errorMessage } from '@/lib/error-message';
import { strings } from '@/strings';

import {
  useCreatePrivateEgressAgent,
  useCreatePrivateEgressConnection,
  usePrivateEgress,
  useRevokePrivateEgressAgent,
  useRotatePrivateEgressAgent,
  useSetPrivateEgressConnection,
} from './api';

export function PrivateEgressSettings({ workspaceId }: { workspaceId: string }) {
  const query = usePrivateEgress(workspaceId);
  const createAgent = useCreatePrivateEgressAgent(workspaceId);
  const rotateAgent = useRotatePrivateEgressAgent(workspaceId);
  const revokeAgent = useRevokePrivateEgressAgent(workspaceId);
  const createConnection = useCreatePrivateEgressConnection(workspaceId);
  const setConnection = useSetPrivateEgressConnection(workspaceId);
  const canEdit = hasRole(useWorkspaceRole(), 'admin');
  const labels = strings.enterpriseAuth;
  const [agentName, setAgentName] = useState('Private API agent');
  const [connectionName, setConnectionName] = useState('Customer API');
  const [origin, setOrigin] = useState('https://api.internal.example');
  const [selectedAgentId, setSelectedAgentId] = useState('');
  const [token, setToken] = useState<string | null>(null);

  if (query.isPending) return <Skeleton className="h-48 w-full max-w-3xl" />;
  if (query.isError) return <FormAlert message={errorMessage(query.error)} />;

  const activeAgents = query.data.agents.filter((agent) => agent.revokedAt === null);
  const connectionAgentId = selectedAgentId === '' ? (activeAgents[0]?.id ?? '') : selectedAgentId;
  const tokenError = errorMessage(createAgent.error);

  return (
    <section className="form-section max-w-3xl space-y-5" aria-labelledby="private-egress-title">
      <div>
        <h3 id="private-egress-title" className="text-lg font-medium">
          {labels.privateEgressTitle}
        </h3>
        <p className="text-sm text-muted-foreground">{labels.privateEgressHelp}</p>
      </div>
      <FormAlert message={tokenError ?? errorMessage(revokeAgent.error)} />
      <FormAlert
        message={errorMessage(createConnection.error) ?? errorMessage(setConnection.error)}
      />
      {token !== null ? (
        <div className="rounded-md border border-warning bg-warning/10 p-3 text-sm" role="alert">
          <p>{labels.privateAgentTokenOnce}</p>
          <code className="mt-2 block break-all select-all">{token}</code>
        </div>
      ) : null}
      <form
        className="grid gap-3 sm:grid-cols-[1fr_auto]"
        onSubmit={(event) => {
          event.preventDefault();
          setToken(null);
          createAgent.mutate(agentName, {
            onSuccess: (result) => {
              setToken(result.token);
            },
          });
        }}
      >
        <div className="space-y-1">
          <Label htmlFor="private-agent-name">{labels.privateAgentName}</Label>
          <Input
            id="private-agent-name"
            value={agentName}
            disabled={!canEdit || createAgent.isPending}
            onChange={(event) => {
              setAgentName(event.target.value);
            }}
          />
        </div>
        <RoleGate min="admin">
          <Button className="self-end" type="submit" disabled={!canEdit || createAgent.isPending}>
            {labels.createPrivateAgent}
          </Button>
        </RoleGate>
      </form>
      {query.data.agents.length === 0 ? (
        <p className="text-sm text-muted-foreground">{labels.privateEgressEmpty}</p>
      ) : (
        <ul className="space-y-2">
          {query.data.agents.map((agent) => (
            <li key={agent.id} className="rounded-md border p-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <p className="font-medium">{agent.name}</p>
                  <p className="text-xs text-muted-foreground">
                    {agent.revokedAt !== null
                      ? labels.privateAgentRevoked
                      : agent.online
                        ? labels.privateAgentOnline
                        : labels.privateAgentOffline}{' '}
                    · …{agent.tokenSuffix}
                  </p>
                </div>
                {agent.revokedAt === null ? (
                  <div className="flex gap-2">
                    <RoleGate min="admin">
                      <Button
                        type="button"
                        variant="outline"
                        disabled={!canEdit || rotateAgent.isPending}
                        onClick={() => {
                          setToken(null);
                          rotateAgent.mutate(agent.id, {
                            onSuccess: (result) => {
                              setToken(result.token);
                            },
                          });
                        }}
                      >
                        {labels.rotatePrivateAgentToken}
                      </Button>
                      <Button
                        type="button"
                        variant="destructive"
                        disabled={!canEdit || revokeAgent.isPending}
                        onClick={() => {
                          revokeAgent.mutate(agent.id);
                        }}
                      >
                        {labels.revokePrivateAgent}
                      </Button>
                    </RoleGate>
                  </div>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      )}
      <form
        className="grid gap-3 border-t pt-5 sm:grid-cols-2"
        onSubmit={(event) => {
          event.preventDefault();
          createConnection.mutate(
            { agentId: connectionAgentId, name: connectionName, origin },
            {
              onSuccess: () => {
                setOrigin('https://api.internal.example');
              },
            },
          );
        }}
      >
        <div className="space-y-1">
          <Label htmlFor="private-connection-agent">{labels.privateConnectionAgent}</Label>
          <select
            id="private-connection-agent"
            className="h-10 w-full rounded-md border border-input bg-background px-3"
            value={connectionAgentId}
            disabled={!canEdit || activeAgents.length === 0}
            onChange={(event) => {
              setSelectedAgentId(event.target.value);
            }}
          >
            {activeAgents.map((agent) => (
              <option key={agent.id} value={agent.id}>
                {agent.name}
              </option>
            ))}
          </select>
        </div>
        <div className="space-y-1">
          <Label htmlFor="private-connection-name">{labels.privateConnectionName}</Label>
          <Input
            id="private-connection-name"
            value={connectionName}
            disabled={!canEdit || activeAgents.length === 0}
            onChange={(event) => {
              setConnectionName(event.target.value);
            }}
          />
        </div>
        <div className="space-y-1 sm:col-span-2">
          <Label htmlFor="private-connection-origin">{labels.privateConnectionOrigin}</Label>
          <Input
            id="private-connection-origin"
            value={origin}
            disabled={!canEdit || activeAgents.length === 0}
            onChange={(event) => {
              setOrigin(event.target.value);
            }}
          />
        </div>
        <RoleGate min="admin">
          <Button
            className="sm:col-span-2 sm:justify-self-start"
            type="submit"
            disabled={!canEdit || activeAgents.length === 0 || createConnection.isPending}
          >
            {labels.createPrivateConnection}
          </Button>
        </RoleGate>
      </form>
      {query.data.connections.length === 0 ? (
        <p className="text-sm text-muted-foreground">{labels.privateConnectionEmpty}</p>
      ) : (
        <ul className="space-y-2">
          {query.data.connections.map((connection) => (
            <li
              key={connection.id}
              className="flex flex-wrap items-center justify-between gap-3 rounded-md border p-3"
            >
              <div>
                <p className="font-medium">
                  {connection.name} · {connection.agentName}
                </p>
                <p className="break-all text-xs text-muted-foreground">{connection.origin}</p>
                <p className="mt-1 text-xs text-muted-foreground">
                  {labels.privateConnectionId}: <code className="select-all">{connection.id}</code>
                </p>
                <p className="text-xs text-muted-foreground">
                  {connection.enabled
                    ? labels.privateConnectionEnabled
                    : labels.privateConnectionDisabled}
                  {' · '}
                  {connection.agentOnline ? labels.privateAgentOnline : labels.privateAgentOffline}
                </p>
              </div>
              <RoleGate min="admin">
                <Button
                  type="button"
                  variant="outline"
                  disabled={!canEdit || setConnection.isPending || !connection.agentOnline}
                  onClick={() => {
                    setConnection.mutate({
                      connectionId: connection.id,
                      enabled: !connection.enabled,
                    });
                  }}
                >
                  {connection.enabled
                    ? labels.disablePrivateConnection
                    : labels.enablePrivateConnection}
                </Button>
              </RoleGate>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
