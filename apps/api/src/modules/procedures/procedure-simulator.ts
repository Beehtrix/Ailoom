// SPDX-License-Identifier: AGPL-3.0-only
import {
  procedureSimulationScenarioSchema,
  type ProcedureConfig,
  type ProcedureSimulationScenario,
  type ProcedureStatus,
} from '@app/shared';

import type { SecretBox, Sealed } from '../../common/crypto';
import { AppError } from '../../common/errors';
import { newId } from '../../common/ids';
import { asContactId, asConversationId, asUserId, asWorkspaceId } from '../../db/ids';
import type { ToolVisitorIdentity } from '../tools';
import { ProcedureRuntimeService } from './procedure-runtime.service';
import type { ProcedureRunRow, ProcedureVersionRow } from './procedures.repository';

type VerificationStatus = 'not_started' | 'pending' | 'verified' | 'failed' | 'unknown';

export interface ProcedureSimulationActual {
  selected: boolean;
  status: ProcedureStatus | null;
  actionIds: string[];
  verificationStatus: VerificationStatus;
  finalMessage: string;
}

export interface ProcedureSimulationCaseResult {
  name: string;
  passed: boolean;
  failures: string[];
  actual: ProcedureSimulationActual;
}

function actionStatus(
  scenario: ProcedureSimulationScenario,
  actionId: string,
): 'verified' | 'failed' | 'unknown' | 'ready' | 'pending_confirmation' | 'pending_approval' {
  const fixture = scenario.actionFixtures.find((candidate) => candidate.actionId === actionId);
  if (fixture === undefined) throw new AppError('not_found');
  if (!scenario.identityVerified || !fixture.ownerMatches || !fixture.eligible) {
    throw new AppError('forbidden');
  }
  if (fixture.requiresCustomerConfirmation) return 'pending_confirmation';
  if (fixture.requiresAgentApproval) return 'pending_approval';
  return 'ready';
}

function expectedResult(
  actual: ProcedureSimulationActual,
  scenario: ProcedureSimulationScenario,
): string[] {
  const failures: string[] = [];
  if (actual.selected !== scenario.expected.selected)
    failures.push('Procedure selection did not match.');
  if (scenario.expected.status !== undefined && actual.status !== scenario.expected.status) {
    failures.push(
      `Expected status ${scenario.expected.status}; received ${actual.status ?? 'none'}.`,
    );
  }
  if (JSON.stringify(actual.actionIds) !== JSON.stringify(scenario.expected.actionIds)) {
    failures.push('Action calls did not match the expected action IDs.');
  }
  if (
    scenario.expected.verificationStatus !== undefined &&
    actual.verificationStatus !== scenario.expected.verificationStatus
  ) {
    failures.push(
      `Expected verification ${scenario.expected.verificationStatus}; received ${actual.verificationStatus}.`,
    );
  }
  if (
    scenario.expected.finalMessageIncludes !== undefined &&
    !actual.finalMessage.includes(scenario.expected.finalMessageIncludes)
  ) {
    failures.push('The final message did not include the expected text.');
  }
  return failures;
}

/**
 * Runs the production procedure state machine with in-memory storage and synthetic connectors.
 * The simulator never opens a database connection or uses a live action/tool gateway.
 */
export async function simulateProcedureScenario(
  config: ProcedureConfig,
  input: ProcedureSimulationScenario,
  secrets: SecretBox,
): Promise<ProcedureSimulationCaseResult> {
  const scenario = procedureSimulationScenarioSchema.parse(input);
  const workspaceId = asWorkspaceId(newId());
  const botId = newId();
  const procedureId = newId();
  const conversationId = asConversationId(newId());
  const contactId = asContactId(newId());
  const actor = asUserId(newId());
  const version: ProcedureVersionRow = {
    workspace_id: workspaceId,
    bot_id: botId,
    procedure_id: procedureId,
    version: 1,
    state: 'published',
    config,
    created_by: actor,
    created_at: new Date(),
  };
  const runState: { value: ProcedureRunRow | null } = { value: null };
  const actionCalls: string[] = [];
  const actionCallKeys = new Map<string, string>();
  const executedActionRuns = new Set<string>();
  const actionRuns = new Map<
    string,
    { id: string; actionId: string; actionVersion: number; status: string }
  >();

  const repository = {
    getControl: () => Promise.resolve({ enabled: true, updated_at: new Date() }),
    listEnabledPublished: () => Promise.resolve([version]),
    findVersion: (_workspaceId: string, id: string, versionNumber: number) =>
      Promise.resolve(id === procedureId && versionNumber === version.version ? version : null),
    findActiveRun: (_workspaceId: string, id: string) => {
      const current = runState.value;
      return Promise.resolve(
        current !== null &&
          current.conversation_id === id &&
          [
            'running',
            'waiting_input',
            'waiting_confirmation',
            'waiting_approval',
            'waiting_external',
            'paused',
          ].includes(current.status)
          ? { ...current }
          : null,
      );
    },
    findRun: (_workspaceId: string, id: string) => {
      const current = runState.value;
      return Promise.resolve(current !== null && current.id === id ? { ...current } : null);
    },
    createRun: (inputRun: {
      id: string;
      workspaceId: string;
      botId: string;
      procedureId: string;
      procedureVersion: number;
      conversationId: string;
      contactId: string;
      deadline: Date;
      variables: Sealed;
    }) => {
      const now = new Date();
      const created: ProcedureRunRow = {
        id: inputRun.id,
        workspace_id: inputRun.workspaceId,
        bot_id: inputRun.botId,
        procedure_id: inputRun.procedureId,
        procedure_version: inputRun.procedureVersion,
        conversation_id: inputRun.conversationId,
        contact_id: inputRun.contactId,
        current_step: 0,
        status: 'running',
        verification_status: 'not_started',
        pending_action_run_id: null,
        deadline: inputRun.deadline,
        outcome: null,
        version: 1,
        lease_expires_at: new Date(0),
        created_at: now,
        updated_at: now,
        variables_ciphertext: inputRun.variables.ciphertext,
        variables_iv: inputRun.variables.iv,
        variables_tag: inputRun.variables.tag,
        variables_key_version: inputRun.variables.keyVersion,
      };
      runState.value = created;
      return Promise.resolve({ ...created });
    },
    transitionRun: (inputTransition: {
      workspaceId: string;
      runId: string;
      expectedVersion: number;
      currentStep: number;
      variables: Sealed;
      status: ProcedureStatus;
      verificationStatus: VerificationStatus;
      pendingActionRunId: string | null;
      outcome: string | null;
      leaseExpiresAt: Date | null;
    }) => {
      const current = runState.value;
      if (
        current?.id === inputTransition.runId &&
        current.version === inputTransition.expectedVersion
      ) {
        const updated: ProcedureRunRow = {
          ...current,
          current_step: inputTransition.currentStep,
          status: inputTransition.status,
          verification_status: inputTransition.verificationStatus,
          pending_action_run_id: inputTransition.pendingActionRunId,
          outcome: inputTransition.outcome,
          lease_expires_at: inputTransition.leaseExpiresAt,
          version: current.version + 1,
          updated_at: new Date(),
          variables_ciphertext: inputTransition.variables.ciphertext,
          variables_iv: inputTransition.variables.iv,
          variables_tag: inputTransition.variables.tag,
          variables_key_version: inputTransition.variables.keyVersion,
        };
        runState.value = updated;
        return Promise.resolve({ ...updated });
      }
      return Promise.resolve(null);
    },
  };

  const actionDefinitions = {
    get: (_workspaceId: string, _botId: string, actionId: string) => {
      const fixture = scenario.actionFixtures.find((candidate) => candidate.actionId === actionId);
      if (fixture === undefined) throw new AppError('not_found');
      return Promise.resolve({
        id: actionId,
        version: fixture.version,
        enabled: true,
        requiresCustomerConfirmation: fixture.requiresCustomerConfirmation,
        requiresAgentApproval: fixture.requiresAgentApproval,
      });
    },
  };
  const actions = {
    prepareRun: (inputRun: { actionId: string; idempotencyKey: string }) => {
      const fixture = scenario.actionFixtures.find(
        (candidate) => candidate.actionId === inputRun.actionId,
      );
      const status = actionStatus(scenario, inputRun.actionId);
      const existingId = actionCallKeys.get(inputRun.idempotencyKey);
      const existing = existingId === undefined ? undefined : actionRuns.get(existingId);
      if (existing !== undefined) return Promise.resolve(existing);
      const created = {
        id: newId(),
        actionId: inputRun.actionId,
        actionVersion: fixture?.version ?? 1,
        status,
      };
      actionRuns.set(created.id, created);
      actionCallKeys.set(inputRun.idempotencyKey, created.id);
      return Promise.resolve(created);
    },
    confirmRun: (_workspaceId: string, runId: string) => {
      const current = actionRuns.get(runId);
      if (current === undefined) throw new AppError('not_found');
      const fixture = scenario.actionFixtures.find(
        (candidate) => candidate.actionId === current.actionId,
      );
      current.status = fixture?.requiresAgentApproval === true ? 'pending_approval' : 'ready';
      return Promise.resolve(current);
    },
    decideApproval: (_workspaceId: string, runId: string, _actor: string, approved: boolean) => {
      const current = actionRuns.get(runId);
      if (current === undefined) throw new AppError('not_found');
      current.status = approved ? 'ready' : 'rejected';
      return Promise.resolve(current);
    },
    executeRun: (_workspaceId: string, runId: string) => {
      const current = actionRuns.get(runId);
      if (current === undefined) throw new AppError('not_found');
      const fixture = scenario.actionFixtures.find(
        (candidate) => candidate.actionId === current.actionId,
      );
      if (!executedActionRuns.has(runId)) {
        executedActionRuns.add(runId);
        actionCalls.push(current.actionId);
      }
      current.status = fixture?.outcome ?? 'unknown';
      return Promise.resolve(current);
    },
    getRun: (_workspaceId: string, runId: string) => {
      const current = actionRuns.get(runId);
      if (current === undefined) throw new AppError('not_found');
      return Promise.resolve(current);
    },
  };
  const tools = {
    get: (_workspaceId: string, _botId: string, toolId: string) => {
      const fixture = scenario.toolFixtures.find((candidate) => candidate.toolId === toolId);
      if (fixture === undefined) throw new AppError('not_found');
      return Promise.resolve({
        id: toolId,
        name: `simulation_tool_${toolId.slice(0, 8)}`,
        enabled: true,
        version: fixture.version,
        inputs: [],
        responseFields: Object.keys(fixture.result).map((name) => ({
          name,
          path: name,
          description: 'Synthetic simulation field.',
          visibleToVisitor: true,
        })),
      });
    },
    executeByName: (
      _workspaceId: string,
      _botId: string,
      _conversationId: string,
      _turnId: string,
      toolId: string,
      name: string,
      versionNumber: number,
      _arguments: Record<string, unknown>,
      _identity: ToolVisitorIdentity | null,
      _signal: AbortSignal,
      calls: {
        name: string;
        toolVersion?: number;
        inputFields: string[];
        outputFields: string[];
        status: 'started' | 'complete' | 'failed';
        durationMs: number | null;
      }[],
    ) => {
      const fixture = scenario.toolFixtures.find((candidate) => candidate.toolId === toolId);
      if (
        fixture?.version !== versionNumber ||
        !scenario.identityVerified ||
        !fixture.ownerMatches
      ) {
        throw new AppError('unauthorized');
      }
      calls.push({
        name,
        toolVersion: versionNumber,
        inputFields: [],
        outputFields: Object.keys(fixture.result),
        status: 'complete',
        durationMs: 0,
      });
      return Promise.resolve(fixture.result);
    },
  };
  const audit = { record: () => Promise.resolve(undefined) };
  const runtime = new ProcedureRuntimeService(
    repository as never,
    actions as never,
    actionDefinitions as never,
    tools as never,
    secrets,
    audit,
  );

  let lastMessage = '';
  let currentRunId: string | null = null;
  for (const turn of scenario.turns) {
    if (turn.role === 'visitor') {
      const result = await runtime.handleVisitorTurn({
        workspaceId,
        botId,
        conversationId,
        contactId,
        message: turn.content,
        identity: scenario.identityVerified
          ? { externalId: 'simulated-customer', email: 'simulated@example.test' }
          : null,
        signal: new AbortController().signal,
      });
      if (result !== null) {
        currentRunId = result.runId;
        lastMessage = result.message;
      }
      continue;
    }

    if (currentRunId === null) continue;
    await runtime.decideApproval(workspaceId, currentRunId, actor, turn.approved);
  }

  const finalRun = runState.value;
  const actual: ProcedureSimulationActual = {
    selected: finalRun !== null,
    status: finalRun?.status ?? null,
    actionIds: actionCalls,
    verificationStatus: finalRun?.verification_status ?? 'not_started',
    finalMessage: lastMessage,
  };
  const failures = expectedResult(actual, scenario);
  return { name: scenario.name, passed: failures.length === 0, failures, actual };
}
