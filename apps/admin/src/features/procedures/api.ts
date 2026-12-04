// SPDX-License-Identifier: AGPL-3.0-only
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';

import { api } from '@/lib/api-client';
import {
  procedureControlSchema,
  procedureDetailSchema,
  procedureDtoSchema,
  procedureSimulationReportSchema,
  type ProcedureConfig,
} from '@app/shared';

const proceduresKey = (workspaceId: string, botId: string) =>
  ['workspaces', workspaceId, 'bots', botId, 'procedures'] as const;
const procedureKey = (workspaceId: string, botId: string, procedureId: string) =>
  [...proceduresKey(workspaceId, botId), procedureId] as const;
const controlKey = (workspaceId: string, botId: string) =>
  [...proceduresKey(workspaceId, botId), 'control'] as const;

export function useBotProcedures(workspaceId: string, botId: string) {
  return useQuery({
    queryKey: proceduresKey(workspaceId, botId),
    queryFn: () =>
      api('/v1/workspaces/' + workspaceId + '/bots/' + botId + '/procedures', {
        schema: z.array(procedureDtoSchema),
      }),
  });
}

export function useProcedure(workspaceId: string, botId: string, procedureId: string | null) {
  return useQuery({
    queryKey: procedureKey(workspaceId, botId, procedureId ?? 'new'),
    enabled: procedureId !== null,
    queryFn: () =>
      api(
        '/v1/workspaces/' + workspaceId + '/bots/' + botId + '/procedures/' + (procedureId ?? ''),
        { schema: procedureDetailSchema },
      ),
  });
}

export function useProcedureControl(workspaceId: string, botId: string) {
  return useQuery({
    queryKey: controlKey(workspaceId, botId),
    queryFn: () =>
      api('/v1/workspaces/' + workspaceId + '/bots/' + botId + '/procedures/control', {
        schema: procedureControlSchema,
      }),
  });
}

export function useSetProcedureControl(workspaceId: string, botId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (enabled: boolean) =>
      api('/v1/workspaces/' + workspaceId + '/bots/' + botId + '/procedures/control', {
        method: 'PATCH',
        body: { enabled },
        schema: procedureControlSchema,
      }),
    onSuccess: () => client.invalidateQueries({ queryKey: controlKey(workspaceId, botId) }),
  });
}

export function useCreateProcedure(workspaceId: string, botId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (config: ProcedureConfig) =>
      api('/v1/workspaces/' + workspaceId + '/bots/' + botId + '/procedures', {
        method: 'POST',
        body: config,
        schema: procedureDtoSchema,
      }),
    onSuccess: () => client.invalidateQueries({ queryKey: proceduresKey(workspaceId, botId) }),
  });
}

export function useSaveProcedureDraft(workspaceId: string, botId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: { procedureId: string; config: ProcedureConfig }) =>
      api(
        '/v1/workspaces/' +
          workspaceId +
          '/bots/' +
          botId +
          '/procedures/' +
          input.procedureId +
          '/draft',
        { method: 'PATCH', body: input.config, schema: procedureDtoSchema },
      ),
    onSuccess: (procedure) => {
      void client.invalidateQueries({ queryKey: proceduresKey(workspaceId, botId) });
      void client.invalidateQueries({ queryKey: procedureKey(workspaceId, botId, procedure.id) });
    },
  });
}

export function usePublishProcedure(workspaceId: string, botId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (procedureId: string) =>
      api(
        '/v1/workspaces/' +
          workspaceId +
          '/bots/' +
          botId +
          '/procedures/' +
          procedureId +
          '/publish',
        { method: 'POST', schema: procedureDtoSchema },
      ),
    onSuccess: (procedure) => {
      void client.invalidateQueries({ queryKey: proceduresKey(workspaceId, botId) });
      void client.invalidateQueries({ queryKey: procedureKey(workspaceId, botId, procedure.id) });
    },
  });
}

export function useSimulateProcedure(workspaceId: string, botId: string) {
  return useMutation({
    mutationFn: (procedureId: string) =>
      api(
        '/v1/workspaces/' +
          workspaceId +
          '/bots/' +
          botId +
          '/procedures/' +
          procedureId +
          '/simulate',
        { method: 'POST', schema: procedureSimulationReportSchema },
      ),
  });
}

export function useRestoreProcedureVersion(workspaceId: string, botId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: { procedureId: string; version: number }) =>
      api(
        '/v1/workspaces/' +
          workspaceId +
          '/bots/' +
          botId +
          '/procedures/' +
          input.procedureId +
          '/restore',
        { method: 'POST', body: { version: input.version }, schema: procedureDtoSchema },
      ),
    onSuccess: (procedure) => {
      void client.invalidateQueries({ queryKey: proceduresKey(workspaceId, botId) });
      void client.invalidateQueries({ queryKey: procedureKey(workspaceId, botId, procedure.id) });
    },
  });
}

export function useSetProcedureEnabled(workspaceId: string, botId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: { procedureId: string; enabled: boolean }) =>
      api(
        '/v1/workspaces/' +
          workspaceId +
          '/bots/' +
          botId +
          '/procedures/' +
          input.procedureId +
          '/enabled',
        { method: 'PATCH', body: { enabled: input.enabled }, schema: procedureDtoSchema },
      ),
    onSuccess: (procedure) => {
      void client.invalidateQueries({ queryKey: proceduresKey(workspaceId, botId) });
      void client.invalidateQueries({ queryKey: procedureKey(workspaceId, botId, procedure.id) });
    },
  });
}

export function useProcedureDiff(
  workspaceId: string,
  botId: string,
  procedureId: string | null,
  from: number | null,
  to: number | null,
) {
  return useQuery({
    queryKey: [...procedureKey(workspaceId, botId, procedureId ?? 'new'), 'diff', from, to],
    enabled: procedureId !== null && from !== null && to !== null,
    queryFn: () =>
      api(
        '/v1/workspaces/' +
          workspaceId +
          '/bots/' +
          botId +
          '/procedures/' +
          (procedureId ?? '') +
          '/diff?from=' +
          String(from) +
          '&to=' +
          String(to),
        {
          schema: z.object({
            fromVersion: z.number(),
            toVersion: z.number(),
            changes: z.array(z.unknown()),
          }),
        },
      ),
  });
}
