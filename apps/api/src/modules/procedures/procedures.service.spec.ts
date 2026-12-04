// SPDX-License-Identifier: AGPL-3.0-only
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { ProcedureConfig, ProcedureSimulationScenario } from '@app/shared';

import { SecretBox } from '../../common/crypto';
import { AppError } from '../../common/errors';
import { newId } from '../../common/ids';
import { asUserId, asWorkspaceId } from '../../db/ids';
import type { ProcedureRow, ProcedureVersionRow } from './procedures.repository';
import { ProceduresService } from './procedures.service';

const workspaceId = asWorkspaceId(newId());
const botId = newId();
const procedureId = newId();
const actor = asUserId(newId());

function config(testScenarios?: ProcedureSimulationScenario[]): ProcedureConfig {
  return {
    name: 'resend invoice request',
    description: 'Send a duplicate invoice request to a teammate.',
    deadlineMinutes: 30,
    triggerPhrases: ['resend my invoice'],
    variables: [],
    knowledgeSourceIds: [],
    steps: [{ type: 'finish', message: 'I have received your invoice request.' }],
    ...(testScenarios === undefined ? {} : { testScenarios }),
  };
}

function scenario(expectedStatus: 'completed' | 'handed_off'): ProcedureSimulationScenario {
  return {
    name: 'invoice request',
    identityVerified: true,
    turns: [{ role: 'visitor', content: 'Please resend my invoice' }],
    toolFixtures: [],
    actionFixtures: [],
    expected: {
      selected: true,
      status: expectedStatus,
      actionIds: [],
    },
  };
}

function harness(draftConfig: ProcedureConfig, publishedConfig: ProcedureConfig | null = null) {
  const procedure: ProcedureRow = {
    id: procedureId,
    workspace_id: workspaceId,
    bot_id: botId,
    name: draftConfig.name,
    draft_version: 2,
    published_version: publishedConfig === null ? null : 1,
    enabled: false,
    archived_at: null,
    created_at: new Date(),
    updated_at: new Date(),
  };
  const draft: ProcedureVersionRow = {
    workspace_id: workspaceId,
    bot_id: botId,
    procedure_id: procedureId,
    version: 2,
    state: 'draft',
    config: draftConfig,
    created_by: actor,
    created_at: new Date(),
  };
  const published: ProcedureVersionRow | null =
    publishedConfig === null
      ? null
      : {
          ...draft,
          version: 1,
          state: 'published',
          config: publishedConfig,
        };
  const publishedProcedure = { ...procedure, draft_version: null, published_version: 2 };
  const repository = {
    findForBot: vi.fn(() => Promise.resolve(procedure)),
    findVersion: vi.fn((_workspace: unknown, _id: unknown, version: number) =>
      Promise.resolve(version === 2 ? draft : published),
    ),
    listPublishedForBot: vi.fn(() => Promise.resolve([])),
    recordSimulationRun: vi.fn(() => Promise.resolve()),
    transaction: vi.fn((work: (manager: { query: ReturnType<typeof vi.fn> }) => unknown) =>
      Promise.resolve(work({ query: vi.fn() })),
    ),
    publishDraft: vi.fn(() =>
      Promise.resolve({ procedure: publishedProcedure, version: { version: 2 } }),
    ),
  };
  const ds = { query: vi.fn(() => Promise.resolve([])) };
  const bots = { get: vi.fn(() => Promise.resolve({ id: botId })) };
  const actions = {
    get: vi.fn(() =>
      Promise.resolve({
        enabled: true,
        version: 1,
        inputs: [],
        requiresCustomerConfirmation: false,
      }),
    ),
  };
  const audit = { record: vi.fn(() => Promise.resolve()) };
  const service = new ProceduresService(
    ds as never,
    bots as never,
    {} as never,
    actions as never,
    repository as never,
    audit,
    new SecretBox([{ version: 1, key: Buffer.alloc(32, 7) }]),
  );
  return { service, repository };
}

describe('ProceduresService simulation gate', () => {
  beforeEach(() => vi.clearAllMocks());

  it('blocks publishing when no synthetic scenario is saved', async () => {
    const h = harness(config());

    const error = await h.service.publish(workspaceId, botId, procedureId, actor).then(
      () => null,
      (reason: unknown) => reason,
    );
    expect(error).toBeInstanceOf(AppError);
    if (!(error instanceof AppError)) throw error;
    expect(error.code).toBe('validation_failed');
    expect(error.details?.[0]?.path).toBe('testScenarios.scenario suite');
    expect(error.details?.[0]?.message).toContain('at least one');
    expect(h.repository.transaction).not.toHaveBeenCalled();
  });

  it('publishes after all saved synthetic scenarios pass', async () => {
    const h = harness(config([scenario('completed')]));

    await expect(h.service.publish(workspaceId, botId, procedureId, actor)).resolves.toMatchObject({
      id: procedureId,
      publishedVersion: 2,
    });
    expect(h.repository.publishDraft).toHaveBeenCalledOnce();
  });

  it('requires a passing verified scenario for every action step', async () => {
    const actionId = newId();
    const actionConfig: ProcedureConfig = {
      ...config([scenario('handed_off')]),
      steps: [
        { type: 'act', actionId, actionVersion: 1, arguments: {} },
        { type: 'finish', message: 'The change is complete.' },
      ],
    };
    const h = harness(actionConfig);

    const error = await h.service.publish(workspaceId, botId, procedureId, actor).then(
      () => null,
      (reason: unknown) => reason,
    );
    expect(error).toBeInstanceOf(AppError);
    if (!(error instanceof AppError)) throw error;
    expect(error.code).toBe('validation_failed');
    expect(error.details?.[0]?.path).toBe('testScenarios.invoice request');
    expect(error.details?.[0]?.message).toContain('verifies action');
    expect(h.repository.transaction).not.toHaveBeenCalled();
  });

  it('compares draft simulations with the currently published version', async () => {
    const h = harness(config([scenario('completed')]), {
      ...config([scenario('handed_off')]),
      steps: [{ type: 'handoff', message: 'A teammate will take a look.' }],
    });

    const report = await h.service.simulateDraft(workspaceId, botId, procedureId);

    expect(report).toMatchObject({
      version: 2,
      passed: true,
      cases: [
        {
          passed: true,
          actual: { status: 'completed' },
          baseline: { status: 'handed_off' },
        },
      ],
    });
    expect(h.repository.recordSimulationRun).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId,
        botId,
        procedureId,
        procedureVersion: 2,
        passed: true,
        casesTotal: 1,
        casesPassed: 1,
      }),
    );
  });
});
