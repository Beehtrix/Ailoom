// SPDX-License-Identifier: AGPL-3.0-only
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';

import { api } from '@/lib/api-client';

const settingsSchema = z.record(z.string(), z.unknown());
const scimStatusSchema = z.object({ configured: z.boolean(), suffix: z.string().nullable() });
const tokenSchema = z.object({ token: z.string().min(1) });

export const enterpriseAuthKey = (workspaceId: string) =>
  ['workspaces', workspaceId, 'enterprise-auth'] as const;

export function useEnterpriseAuth(workspaceId: string) {
  return useQuery({
    queryKey: enterpriseAuthKey(workspaceId),
    queryFn: async () => {
      const [sso, scim] = await Promise.all([
        api(`/v1/workspaces/${workspaceId}/sso`, { schema: settingsSchema }),
        api(`/v1/workspaces/${workspaceId}/scim`, { schema: scimStatusSchema }),
      ]);
      return { sso, scim };
    },
  });
}

export function useSaveSsoConfig(workspaceId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (config: unknown) =>
      api(`/v1/workspaces/${workspaceId}/sso`, {
        method: 'PUT',
        body: config,
        schema: settingsSchema,
      }),
    onSuccess: () => client.invalidateQueries({ queryKey: enterpriseAuthKey(workspaceId) }),
  });
}

export function useRotateScimToken(workspaceId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: () =>
      api(`/v1/workspaces/${workspaceId}/scim-token`, {
        method: 'POST',
        schema: tokenSchema,
      }),
    onSuccess: () => client.invalidateQueries({ queryKey: enterpriseAuthKey(workspaceId) }),
  });
}
