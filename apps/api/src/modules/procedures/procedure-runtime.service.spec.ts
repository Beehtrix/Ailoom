// SPDX-License-Identifier: AGPL-3.0-only
import { randomBytes } from 'node:crypto';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { ProcedureConfig, ProcedureStatus } from '@app/shared';

import { SecretBox } from '../../common/crypto';
import { newId } from '../../common/ids';
import { asContactId, asUserId, asWorkspaceId } from '../../db/ids';
import { ProcedureRuntimeService } from './procedure-runtime.service';
import type { ProcedureRunRow, ProcedureVersionRow } from './procedures.repository';

const workspaceId = asWorkspaceId(newId());
const botId = newId();
const procedureId = newId();
const conversationId = newId();
const contactId = asContactId(newId());
const box = new SecretBox([{ version: 1, key: randomBytes(32) }]);

function config(steps: ProcedureConfig['steps']): ProcedureConfig {
  return {
    name: 'change address',
    description: 'Change an eligible delivery address.',
    deadlineMinutes: 30,
    triggerPhrases: ['change my delivery address'],
    variables: [{ name: 'address', type: 'string', maxLength: 200, sensitive: true }],
    knowledgeSourceIds: [],
    steps,
  };
}

function harness(procedureConfig: ProcedureConfig) {
  const version: ProcedureVersionRow = {
    workspace_id: workspaceId,
    bot_id: botId,
    procedure_id: procedureId,
    version: 1,
    state: 'published',
    config: procedureConfig,
    created_by: newId(),
    created_at: new Date(),
  };
  let run: ProcedureRunRow | null = null;
  const repository = {
    findActiveRun: vi.fn(() => Promise.resolve(run === null ? null : { ...run })),
    findVersion: vi.fn(() => Promise.resolve(version)),
    getControl: vi.fn(() => Promise.resolve({ enabled: true, updated_at: new Date() })),
    findForBot: vi.fn(() => Promise.resolve({ enabled: true })),
    listEnabledPublished: vi.fn(() => Promise.resolve([version])),
    createRun: vi.fn(
      (input: {
        id: string;
        workspaceId: string;
        botId: string;
        procedureId: string;
        procedureVersion: number;
        conversationId: string;
        contactId: string;
        deadline: Date;
        variables: ReturnType<SecretBox['seal']>;
      }) => {
        const now = new Date();
        run = {
          id: input.id,
          workspace_id: input.workspaceId,
          bot_id: input.botId,
          procedure_id: input.procedureId,
          procedure_version: input.procedureVersion,
          conversation_id: input.conversationId,
          contact_id: input.contactId,
          current_step: 0,
          status: 'running',
          verification_status: 'not_started',
          pending_action_run_id: null,
          deadline: input.deadline,
          external_wait_event_type: null,
          next_due_at: null,
          retry_count: 0,
          retry_budget: 3,
          follow_up_count: 0,
          outcome: null,
          version: 1,
          lease_expires_at: new Date(0),
          created_at: now,
          updated_at: now,
          variables_ciphertext: input.variables.ciphertext,
          variables_iv: input.variables.iv,
          variables_tag: input.variables.tag,
          variables_key_version: input.variables.keyVersion,
        };
        return Promise.resolve({ ...run });
      },
    ),
    transitionRun: vi.fn(
      (input: {
        workspaceId: string;
        runId: string;
        expectedVersion: number;
        currentStep: number;
        variables: ReturnType<SecretBox['seal']>;
        status: ProcedureStatus;
        verificationStatus: ProcedureRunRow['verification_status'];
        pendingActionRunId: string | null;
        outcome: string | null;
        leaseExpiresAt: Date | null;
        externalWaitEventType?: string | null;
        nextDueAt?: Date | null;
        retryCount?: number;
        retryBudget?: number;
      }) => {
        if (run?.version !== input.expectedVersion) return Promise.resolve(null);
        run = {
          ...run,
          current_step: input.currentStep,
          status: input.status,
          verification_status: input.verificationStatus,
          pending_action_run_id: input.pendingActionRunId,
          outcome: input.outcome,
          lease_expires_at: input.leaseExpiresAt,
          external_wait_event_type: input.externalWaitEventType ?? null,
          next_due_at: input.nextDueAt ?? null,
          retry_count: input.retryCount ?? run.retry_count ?? 0,
          retry_budget: input.retryBudget ?? run.retry_budget ?? 3,
          version: run.version + 1,
          updated_at: new Date(),
          variables_ciphertext: input.variables.ciphertext,
          variables_iv: input.variables.iv,
          variables_tag: input.variables.tag,
          variables_key_version: input.variables.keyVersion,
        };
        return Promise.resolve({ ...run });
      },
    ),
    findRun: vi.fn(() => Promise.resolve(run === null ? null : { ...run })),
    setFollowUpPreference: vi.fn(() => Promise.resolve()),
    advanceExternalEvent: vi.fn(() => {
      if (run === null) return Promise.resolve(null);
      run = {
        ...run,
        current_step: run.current_step + 1,
        status: 'running',
        external_wait_event_type: null,
        next_due_at: null,
        lease_expires_at: new Date(Date.now() + 120_000),
        version: run.version + 1,
      };
      return Promise.resolve({ ...run });
    }),
    findContactIdentity: vi.fn(() =>
      Promise.resolve({ externalId: null, email: 'verified@example.com' }),
    ),
    markConversationForHandoff: vi.fn(() => Promise.resolve()),
  };
  const actions = {
    getRun: vi.fn(),
    prepareRun: vi.fn(),
    confirmRun: vi.fn(),
    decideApproval: vi.fn(),
    executeRun: vi.fn(),
  };
  const actionDefinitions = { get: vi.fn() };
  const tools = { get: vi.fn(), executeByName: vi.fn() };
  const audit = { record: vi.fn(() => Promise.resolve()) };
  const service = new ProcedureRuntimeService(
    repository as never,
    actions as never,
    actionDefinitions as never,
    tools as never,
    box,
    audit,
  );
  const input = (message: string, onStarted = vi.fn()) => ({
    workspaceId,
    botId,
    conversationId,
    contactId,
    message,
    identity: null,
    signal: new AbortController().signal,
    onStarted,
  });
  return {
    service,
    repository,
    actions,
    actionDefinitions,
    tools,
    audit,
    input,
    getRun: () => run,
  };
}

describe('ProcedureRuntimeService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('returns not found for run mutations when the run is outside the workspace', async () => {
    const h = harness(config([{ type: 'finish', message: 'Done.' }]));
    const actor = asUserId(newId());
    const foreignRunId = newId();

    await expect(h.service.resumeRun(workspaceId, foreignRunId, actor)).rejects.toMatchObject({
      code: 'not_found',
    });
    await expect(
      h.service.decideApproval(workspaceId, foreignRunId, actor, false),
    ).rejects.toMatchObject({ code: 'not_found' });
  });

  it('persists sensitive inputs encrypted, lets a side question use normal chat, then resumes the pinned run', async () => {
    const h = harness(
      config([
        { type: 'collect', variable: 'address', prompt: 'What is the new address?' },
        { type: 'finish', message: 'The address change has been verified.' },
      ]),
    );
    const onStarted = vi.fn();
    const start = await h.service.handleVisitorTurn(
      h.input('Please change my delivery address', onStarted),
    );
    expect(start).toMatchObject({ status: 'waiting_input', message: 'What is the new address?' });
    expect(onStarted).toHaveBeenCalledOnce();

    const sideQuestion = await h.service.handleVisitorTurn(h.input('help: what are your hours?'));
    expect(sideQuestion).toBeNull();
    expect(h.getRun()?.status).toBe('waiting_input');

    const resumed = await h.service.handleVisitorTurn(h.input('14 Cedar Street'));
    expect(resumed).toMatchObject({
      status: 'completed',
      message: 'The address change has been verified.',
    });
    const encryptedBytes = h.getRun()?.variables_ciphertext.toString('utf8') ?? '';
    expect(encryptedBytes).not.toContain('14 Cedar Street');
    await expect(h.service.getRun(workspaceId, start?.runId ?? '')).resolves.toMatchObject({
      variables: { address: '[hidden]' },
    });
  });

  it('uses compare-and-swap so concurrent answers cannot advance the same step twice', async () => {
    const h = harness(
      config([
        { type: 'collect', variable: 'address', prompt: 'What is the new address?' },
        { type: 'finish', message: 'Done.' },
      ]),
    );
    await h.service.handleVisitorTurn(h.input('change my delivery address'));
    const [first, second] = await Promise.all([
      h.service.handleVisitorTurn(h.input('14 Cedar Street')),
      h.service.handleVisitorTurn(h.input('14 Cedar Street')),
    ]);
    expect([first?.status, second?.status].filter((status) => status === 'completed')).toHaveLength(
      1,
    );
    // The winning request advances input and finishes; the losing request still attempts its
    // stale compare-and-swap once, which the repository rejects.
    expect(h.repository.transitionRun).toHaveBeenCalledTimes(4);
    expect(h.getRun()?.version).toBe(4);
  });

  it('hands off instead of using a stale action version', async () => {
    const actionId = newId();
    const h = harness(
      config([
        { type: 'collect', variable: 'address', prompt: 'What is the new address?' },
        {
          type: 'act',
          actionId,
          actionVersion: 2,
          arguments: { address: { source: 'variable', variable: 'address' } },
        },
        { type: 'finish', message: 'Done.' },
      ]),
    );
    await h.service.handleVisitorTurn(h.input('change my delivery address'));
    h.actionDefinitions.get.mockResolvedValue({ id: actionId, enabled: true, version: 3 });
    const result = await h.service.handleVisitorTurn(h.input('14 Cedar Street'));
    expect(result).toMatchObject({ status: 'handed_off', handoff: true });
    expect(h.actions.prepareRun).not.toHaveBeenCalled();
  });

  it('does not execute when the action version changes between lookup and preparation', async () => {
    const actionId = newId();
    const h = harness(
      config([
        { type: 'collect', variable: 'address', prompt: 'What is the new address?' },
        {
          type: 'act',
          actionId,
          actionVersion: 2,
          arguments: { address: { source: 'variable', variable: 'address' } },
        },
        { type: 'finish', message: 'Done.' },
      ]),
    );
    await h.service.handleVisitorTurn(h.input('change my delivery address'));
    h.actionDefinitions.get.mockResolvedValue({ id: actionId, enabled: true, version: 2 });
    h.actions.prepareRun.mockResolvedValue({
      id: newId(),
      actionId,
      actionVersion: 3,
      conversationId,
      status: 'ready',
      confirmationExpiresAt: null,
      approvalExpiresAt: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    const result = await h.service.handleVisitorTurn(h.input('14 Cedar Street'));

    expect(result).toMatchObject({ status: 'handed_off', handoff: true });
    expect(h.actions.executeRun).not.toHaveBeenCalled();
  });

  it('persists an external wait with a due time and configured retry budget', async () => {
    const h = harness(
      config([
        { type: 'wait', eventType: 'order.status_changed', timeoutMinutes: 60, retryBudget: 2 },
        { type: 'finish', message: 'The order update is complete.' },
      ]),
    );

    const result = await h.service.handleVisitorTurn(h.input('change my delivery address'));

    expect(result).toMatchObject({ status: 'waiting_external' });
    expect(h.getRun()).toMatchObject({
      external_wait_event_type: 'order.status_changed',
      retry_budget: 2,
      status: 'waiting_external',
    });
    expect(h.getRun()?.next_due_at?.getTime()).toBeGreaterThan(Date.now());
  });

  it('resumes the pinned procedure after a worker consumes an external event', async () => {
    const h = harness(
      config([
        { type: 'wait', eventType: 'order.status_changed', timeoutMinutes: 60, retryBudget: 3 },
        { type: 'finish', message: 'The order update is complete.' },
      ]),
    );
    await h.service.handleVisitorTurn(h.input('change my delivery address'));

    await h.service.resumeExternalEvent(workspaceId, newId());

    expect(h.repository.advanceExternalEvent).toHaveBeenCalledOnce();
    expect(h.getRun()).toMatchObject({ status: 'completed', current_step: 1 });
  });

  it('lets visitors explicitly opt into and out of email follow-up without advancing a task', async () => {
    const h = harness(
      config([
        { type: 'wait', eventType: 'order.status_changed', timeoutMinutes: 60, retryBudget: 3 },
        { type: 'finish', message: 'The order update is complete.' },
      ]),
    );
    await h.service.handleVisitorTurn(h.input('change my delivery address'));

    const optedIn = await h.service.handleVisitorTurn({
      ...h.input('email updates'),
      identity: { externalId: 'customer-17', email: 'verified@example.com' },
    });
    expect(optedIn?.message).toContain('Email task updates are on');
    expect(h.repository.setFollowUpPreference).toHaveBeenLastCalledWith(
      workspaceId,
      contactId,
      true,
    );
    expect(h.getRun()?.status).toBe('waiting_external');

    const optedOut = await h.service.handleVisitorTurn(h.input('STOP EMAIL UPDATES'));
    expect(optedOut?.message).toContain('turned off');
    expect(h.repository.setFollowUpPreference).toHaveBeenLastCalledWith(
      workspaceId,
      contactId,
      false,
    );
    expect(h.getRun()?.status).toBe('waiting_external');
  });

  it('allows an agent to finish a waiting task from the inbox', async () => {
    const h = harness(
      config([
        { type: 'wait', eventType: 'order.status_changed', timeoutMinutes: 60, retryBudget: 3 },
        { type: 'finish', message: 'The order update is complete.' },
      ]),
    );
    await h.service.handleVisitorTurn(h.input('change my delivery address'));

    const completed = await h.service.completeRun(
      workspaceId,
      h.getRun()?.id ?? '',
      asUserId(newId()),
    );

    expect(completed.status).toBe('completed');
    expect(completed.outcome).toBe('agent_completed');
    expect(h.audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'bot.procedure_run_completed_by_agent' }),
    );
  });

  it('lets an agent resume past an external wait from the inbox', async () => {
    const h = harness(
      config([
        { type: 'wait', eventType: 'order.status_changed', timeoutMinutes: 60, retryBudget: 3 },
        { type: 'finish', message: 'The order update is complete.' },
      ]),
    );
    await h.service.handleVisitorTurn(h.input('change my delivery address'));

    const resumed = await h.service.resumeRun(workspaceId, h.getRun()?.id ?? '', asUserId(newId()));

    expect(resumed).toMatchObject({ status: 'running', currentStep: 1 });
    expect(h.getRun()?.external_wait_event_type).toBeNull();
    expect(h.getRun()?.next_due_at).toBeNull();
  });
});
