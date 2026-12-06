// SPDX-License-Identifier: AGPL-3.0-only
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';

import { api } from '@/lib/api-client';

const agentSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  tokenSuffix: z.string(),
  revokedAt: z.iso.datetime().nullable(),
  lastSeenAt: z.iso.datetime().nullable(),
  online: z.boolean(),
  createdAt: z.iso.datetime(),
});

const connectionSchema = z.object({
  id: z.uuid(),
  agentId: z.uuid(),
  agentName: z.string(),
  name: z.string(),
  origin: z.string(),
  enabled: z.boolean(),
  agentOnline: z.boolean(),
  agentLastSeenAt: z.iso.datetime().nullable(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});

const tokenSchema = z.object({
  token: z.string().min(1),
  tokenSuffix: z.string().min(1).optional(),
});
const createdAgentSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  token: z.string().min(1),
  tokenSuffix: z.string(),
});
const privateEgressKey = (workspaceId: string) =>
  ['workspaces', workspaceId, 'private-egress'] as const;

export function usePrivateEgress(workspaceId: string) {
  return useQuery({
    queryKey: privateEgressKey(workspaceId),
    queryFn: async () => {
      const base = `/v1/workspaces/${workspaceId}/private-egress`;
      const [agents, connections] = await Promise.all([
        api(`${base}/agents`, { schema: z.array(agentSchema) }),
        api(`${base}/connections`, { schema: z.array(connectionSchema) }),
      ]);
      return { agents, connections };
    },
  });
}

function useInvalidateEgress(workspaceId: string) {
  const client = useQueryClient();
  return () => client.invalidateQueries({ queryKey: privateEgressKey(workspaceId) });
}

export function useCreatePrivateEgressAgent(workspaceId: string) {
  const invalidate = useInvalidateEgress(workspaceId);
  return useMutation({
    mutationFn: (name: string) =>
      api(`/v1/workspaces/${workspaceId}/private-egress/agents`, {
        method: 'POST',
        body: { name },
        schema: createdAgentSchema,
      }),
    onSuccess: invalidate,
  });
}

export function useRotatePrivateEgressAgent(workspaceId: string) {
  const invalidate = useInvalidateEgress(workspaceId);
  return useMutation({
    mutationFn: (agentId: string) =>
      api(`/v1/workspaces/${workspaceId}/private-egress/agents/${agentId}/rotate-token`, {
        method: 'POST',
        schema: tokenSchema,
      }),
    onSuccess: invalidate,
  });
}

export function useRevokePrivateEgressAgent(workspaceId: string) {
  const invalidate = useInvalidateEgress(workspaceId);
  return useMutation({
    mutationFn: (agentId: string) =>
      api(`/v1/workspaces/${workspaceId}/private-egress/agents/${agentId}/revoke`, {
        method: 'POST',
        schema: z.undefined(),
      }),
    onSuccess: invalidate,
  });
}

export function useCreatePrivateEgressConnection(workspaceId: string) {
  const invalidate = useInvalidateEgress(workspaceId);
  return useMutation({
    mutationFn: (input: { agentId: string; name: string; origin: string }) =>
      api(`/v1/workspaces/${workspaceId}/private-egress/connections`, {
        method: 'POST',
        body: input,
        schema: connectionSchema,
      }),
    onSuccess: invalidate,
  });
}

export function useSetPrivateEgressConnection(workspaceId: string) {
  const invalidate = useInvalidateEgress(workspaceId);
  return useMutation({
    mutationFn: (input: { connectionId: string; enabled: boolean }) =>
      api(`/v1/workspaces/${workspaceId}/private-egress/connections/${input.connectionId}`, {
        method: 'PATCH',
        body: { enabled: input.enabled },
        schema: connectionSchema,
      }),
    onSuccess: invalidate,
  });
}
