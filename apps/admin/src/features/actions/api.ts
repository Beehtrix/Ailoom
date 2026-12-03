// SPDX-License-Identifier: AGPL-3.0-only
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';

import { api } from '@/lib/api-client';
import {
  botActionDtoSchema,
  workspaceActionControlSchema,
  type CreateBotActionRequest,
  type TestBotActionRequest,
  type UpdateBotActionRequest,
} from '@app/shared';

const actionKeys = (workspaceId: string, botId: string) =>
  ['workspaces', workspaceId, 'bots', botId, 'actions'] as const;
const controlKey = (workspaceId: string) => ['workspaces', workspaceId, 'action-control'] as const;

export function useBotActions(workspaceId: string, botId: string) {
  return useQuery({
    queryKey: actionKeys(workspaceId, botId),
    queryFn: () =>
      api('/v1/workspaces/' + workspaceId + '/bots/' + botId + '/actions', {
        schema: z.array(botActionDtoSchema),
      }),
  });
}

export function useSaveBotAction(workspaceId: string, botId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: {
      id?: string;
      definition: CreateBotActionRequest | UpdateBotActionRequest;
    }) =>
      api(
        '/v1/workspaces/' +
          workspaceId +
          '/bots/' +
          botId +
          '/actions' +
          (input.id === undefined ? '' : '/' + input.id),
        {
          method: input.id === undefined ? 'POST' : 'PATCH',
          body: input.definition,
          schema: botActionDtoSchema,
        },
      ),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: actionKeys(workspaceId, botId) }),
  });
}

export function useDeleteBotAction(workspaceId: string, botId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      api('/v1/workspaces/' + workspaceId + '/bots/' + botId + '/actions/' + id, {
        method: 'DELETE',
        schema: z.undefined(),
      }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: actionKeys(workspaceId, botId) }),
  });
}

export function useTestBotAction(workspaceId: string, botId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: { id: string; body: TestBotActionRequest }) =>
      api('/v1/workspaces/' + workspaceId + '/bots/' + botId + '/actions/' + input.id + '/test', {
        method: 'POST',
        body: input.body,
        schema: z.object({
          ok: z.literal(true),
          actionId: z.string(),
          version: z.number(),
          preconditionStatus: z.number(),
          readbackStatus: z.number(),
        }),
      }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: actionKeys(workspaceId, botId) }),
  });
}

export function useWorkspaceActionControl(workspaceId: string) {
  return useQuery({
    queryKey: controlKey(workspaceId),
    queryFn: () =>
      api('/v1/workspaces/' + workspaceId + '/actions/control', {
        schema: workspaceActionControlSchema,
      }),
  });
}

export function useSetWorkspaceActionControl(workspaceId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (enabled: boolean) =>
      api('/v1/workspaces/' + workspaceId + '/actions/control', {
        method: 'PATCH',
        body: { enabled },
        schema: workspaceActionControlSchema,
      }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: controlKey(workspaceId) }),
  });
}
