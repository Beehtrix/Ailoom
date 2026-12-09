// SPDX-License-Identifier: AGPL-3.0-only
import { Inject, Injectable } from '@nestjs/common';
import type { EntityManager } from 'typeorm';

import {
  type BotActionDto,
  type BotActionRunDto,
  type BotToolDto,
  type ProcedureConfig,
  type ProcedureRunDto,
  type ProcedureStatus,
  type TraceToolCall,
  procedureRunDtoSchema,
} from '@app/shared';

import { SecretBox } from '../../common/crypto';
import { AppError } from '../../common/errors';
import { newId } from '../../common/ids';
import { AUDIT_LOG, type AuditWriter } from '../../common/ports/audit';
import type { ContactId, UserId, WorkspaceId } from '../../db/ids';
import { asContactId, asConversationId } from '../../db/ids';
import { ActionRuntimeService, ActionsService } from '../actions';
import { ToolsService, type ToolVisitorIdentity } from '../tools';
import {
  ProceduresRepository,
  type ProcedureRunRow,
  type ProcedureVersionRow,
} from './procedures.repository';

interface ProcedureVariables {
  values: Record<string, string | number | boolean>;
}

export interface ProcedureTurnInput {
  workspaceId: WorkspaceId;
  botId: string;
  conversationId: string;
  contactId: ContactId;
  message: string;
  identity: ToolVisitorIdentity | null;
  signal: AbortSignal;
  onStarted?: () => void;
}

export interface ProcedureTurnResult {
  message: string;
  runId: string;
  procedureId: string;
  procedureVersion: number;
  status: ProcedureStatus;
  handoff: boolean;
  toolCalls: TraceToolCall[];
  toolTurnId: string | null;
}

function isTerminal(status: ProcedureStatus): boolean {
  return ['completed', 'failed', 'cancelled', 'handed_off'].includes(status);
}

function affirmative(message: string): boolean | null {
  const normalized = message
    .trim()
    .toLocaleLowerCase()
    .replace(/[.!]+$/g, '');
  if (['yes', 'y', 'confirm', 'confirmed', 'go ahead', 'do it'].includes(normalized)) return true;
  if (['no', 'n', 'cancel', 'stop', 'do not', "don't"].includes(normalized)) return false;
  return null;
}

function cancellation(message: string): boolean {
  const normalized = message
    .trim()
    .toLocaleLowerCase()
    .replace(/[.!]+$/g, '');
  return ['cancel', 'cancel task', 'stop', 'stop the task', 'i changed my mind'].includes(
    normalized,
  );
}

function isSideQuestion(message: string): boolean {
  return (
    message.trimStart().startsWith('?') ||
    message.trimStart().toLocaleLowerCase().startsWith('help:')
  );
}

function parseVariable(
  variable: ProcedureConfig['variables'][number],
  raw: string,
): string | number | boolean | null {
  const value = raw.trim();
  if (value === '') return null;
  switch (variable.type) {
    case 'string':
      return value.length <= variable.maxLength ? value : null;
    case 'email':
      return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value) ? value.toLocaleLowerCase() : null;
    case 'number': {
      if (!/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(value)) return null;
      const number = Number(value);
      return Number.isFinite(number) ? number : null;
    }
    case 'boolean': {
      const normalized = value.toLocaleLowerCase();
      if (['yes', 'y', 'true'].includes(normalized)) return true;
      if (['no', 'n', 'false'].includes(normalized)) return false;
      return null;
    }
    case 'enum':
      return (
        variable.options.find(
          (option) => option.toLocaleLowerCase() === value.toLocaleLowerCase(),
        ) ?? null
      );
  }
}

function compareCondition(
  step: Extract<ProcedureConfig['steps'][number], { type: 'condition' }>,
  variables: Record<string, string | number | boolean>,
): boolean {
  const value = variables[step.variable];
  if (step.operator === 'is_set') return value !== undefined;
  return step.operator === 'equals' ? value === step.value : value !== step.value;
}

@Injectable()
export class ProcedureRuntimeService {
  constructor(
    private readonly repository: ProceduresRepository,
    private readonly actions: ActionRuntimeService,
    private readonly actionDefinitions: ActionsService,
    private readonly tools: ToolsService,
    private readonly secrets: SecretBox,
    @Inject(AUDIT_LOG) private readonly audit: AuditWriter,
  ) {}

  /** Selects only an explicit published trigger, otherwise chat handles the visitor normally. */
  async handleVisitorTurn(input: ProcedureTurnInput): Promise<ProcedureTurnResult | null> {
    const active = await this.repository.findActiveRun(input.workspaceId, input.conversationId);
    const normalizedControl = input.message
      .trim()
      .toLocaleLowerCase()
      .replace(/[.!]+$/g, '');
    const optOut = ['stop email updates', 'stop email follow-ups', 'unsubscribe'].includes(
      normalizedControl,
    );
    const optIn = ['email updates', 'email me updates', 'send me email updates'].includes(
      normalizedControl,
    );
    if (optOut) {
      await this.setFollowUpPreference({
        workspaceId: input.workspaceId,
        contactId: input.contactId,
        enabled: false,
      });
      if (active === null) return null;
      const version = await this.repository.findVersion(
        input.workspaceId,
        active.procedure_id,
        active.procedure_version,
      );
      if (version === null) return null;
      return this.result(active, version, 'Email task updates are turned off.', false, [], null);
    }
    if (optIn) {
      if (input.identity?.email === null || input.identity === null) {
        if (active === null) return null;
        const version = await this.repository.findVersion(
          input.workspaceId,
          active.procedure_id,
          active.procedure_version,
        );
        if (version === null) return null;
        return this.result(
          active,
          version,
          'Email updates require a verified email address on your account.',
          false,
          [],
          null,
        );
      }
      await this.setFollowUpPreference({
        workspaceId: input.workspaceId,
        contactId: input.contactId,
        enabled: true,
      });
      if (active === null) return null;
      const version = await this.repository.findVersion(
        input.workspaceId,
        active.procedure_id,
        active.procedure_version,
      );
      if (version === null) return null;
      return this.result(
        active,
        version,
        'Email task updates are on. Reply “STOP EMAIL UPDATES” anytime to turn them off.',
        false,
        [],
        null,
      );
    }
    if (active !== null) {
      const version = await this.repository.findVersion(
        input.workspaceId,
        active.procedure_id,
        active.procedure_version,
      );
      if (version === null)
        return this.failClosed(input, active, 'The saved task version is unavailable.');
      return this.resumeActive(input, active, version, input.message);
    }

    if (cancellation(input.message) || isSideQuestion(input.message)) return null;
    const control = await this.repository.getControl(input.workspaceId, input.botId);
    if (control?.enabled !== true) return null;
    const published = await this.repository.listEnabledPublished(input.workspaceId, input.botId);
    const normalized = input.message.trim().toLocaleLowerCase();
    const matches = published.flatMap((version) =>
      version.config.triggerPhrases
        .filter((phrase) => normalized.includes(phrase.trim().toLocaleLowerCase()))
        .map((phrase) => ({ version, length: phrase.trim().length })),
    );
    matches.sort((a, b) => b.length - a.length);
    const selected = matches[0]?.version;
    if (selected === undefined) return null;

    const variables = this.secrets.seal(
      JSON.stringify({ values: {} } satisfies ProcedureVariables),
    );
    let run: ProcedureRunRow;
    try {
      run = await this.repository.createRun({
        id: newId(),
        workspaceId: input.workspaceId,
        botId: input.botId,
        procedureId: selected.procedure_id,
        procedureVersion: selected.version,
        conversationId: input.conversationId,
        contactId: input.contactId,
        deadline: new Date(Date.now() + selected.config.deadlineMinutes * 60_000),
        variables,
      });
    } catch (error) {
      if (error instanceof AppError) throw error;
      // Another visitor message may win the unique-active-run index. Continue its saved run.
      const raced = await this.repository.findActiveRun(input.workspaceId, input.conversationId);
      if (raced === null) throw error;
      const racedVersion = await this.repository.findVersion(
        input.workspaceId,
        raced.procedure_id,
        raced.procedure_version,
      );
      if (racedVersion === null)
        return this.failClosed(input, raced, 'The saved task version is unavailable.');
      return this.resumeActive(input, raced, racedVersion, input.message);
    }
    input.onStarted?.();
    return this.drive(input, run, selected, [], null);
  }

  async getRun(workspaceId: WorkspaceId, runId: string): Promise<ProcedureRunDto> {
    const run = await this.repository.findRun(workspaceId, runId);
    if (run === null) throw new AppError('not_found');
    const version = await this.repository.findVersion(
      workspaceId,
      run.procedure_id,
      run.procedure_version,
    );
    if (version === null) throw new AppError('not_found');
    return this.toDtoWithEvidence(workspaceId, run, version.config);
  }

  async listRuns(workspaceId: WorkspaceId, conversationId: string): Promise<ProcedureRunDto[]> {
    const rows = await this.repository.listRunsForConversation(workspaceId, conversationId);
    return Promise.all(
      rows.map(async (run) => {
        const version = await this.repository.findVersion(
          workspaceId,
          run.procedure_id,
          run.procedure_version,
        );
        if (version === null) throw new AppError('not_found');
        return this.toDtoWithEvidence(workspaceId, run, version.config);
      }),
    );
  }

  enqueueExternalEvent(input: {
    workspaceId: WorkspaceId;
    runId: string;
    eventId: string;
    eventType: string;
  }): Promise<void> {
    return this.repository.enqueueExternalEvent(input);
  }

  async resumeExternalEvent(workspaceId: WorkspaceId, internalEventId: string): Promise<void> {
    const run = await this.repository.advanceExternalEvent(workspaceId, internalEventId);
    if (run !== null) await this.resumeClaimedRun(run);
  }

  async resumeClaimedRun(run: ProcedureRunRow): Promise<void> {
    const workspaceId = run.workspace_id as WorkspaceId;
    const version = await this.repository.findVersion(
      workspaceId,
      run.procedure_id,
      run.procedure_version,
    );
    if (version === null) {
      await this.repository.markConversationForHandoff(
        workspaceId,
        run.conversation_id,
        new Date(),
      );
      return;
    }
    const identity = await this.repository.findContactIdentity(workspaceId, run.contact_id);
    const input: ProcedureTurnInput = {
      workspaceId,
      botId: run.bot_id,
      conversationId: run.conversation_id,
      contactId: asContactId(run.contact_id),
      message: '',
      identity,
      signal: new AbortController().signal,
    };
    const result = await this.drive(input, run, version, [], null);
    if (result.handoff) {
      await this.repository.markConversationForHandoff(
        workspaceId,
        run.conversation_id,
        new Date(),
      );
    }
  }

  setFollowUpPreference(input: {
    workspaceId: WorkspaceId;
    contactId: ContactId;
    enabled: boolean;
  }): Promise<void> {
    return this.repository.setFollowUpPreference(input.workspaceId, input.contactId, input.enabled);
  }

  recordCustomerResolutionFeedback(input: {
    workspaceId: WorkspaceId;
    botId: string;
    contactId: string;
    conversationId: string;
    messageId: string;
    rating: -1 | 1;
    manager: EntityManager;
  }): Promise<boolean> {
    return this.repository.recordCustomerResolutionFeedback(input);
  }

  async cancelRun(
    workspaceId: WorkspaceId,
    runId: string,
    actor: UserId,
    reason = 'agent_cancelled',
  ) {
    const run = await this.repository.findRun(workspaceId, runId);
    if (run === null) throw new AppError('not_found');
    if (isTerminal(run.status)) return this.getRun(workspaceId, runId);
    const configVersion = await this.repository.findVersion(
      workspaceId,
      run.procedure_id,
      run.procedure_version,
    );
    if (configVersion === null) throw new AppError('not_found');
    const variables = this.openVariables(run);
    const updated = await this.transition(run, variables, {
      currentStep: run.current_step,
      status: 'cancelled',
      verificationStatus: run.verification_status,
      pendingActionRunId: run.pending_action_run_id,
      outcome: reason,
      leaseExpiresAt: null,
      event: 'cancelled',
      actorUserId: actor,
    });
    if (updated === null) throw new AppError('conflict');
    await this.audit.record({
      workspaceId,
      actorUserId: actor,
      action: 'bot.procedure_run_cancelled',
      targetType: 'bot_procedure_run',
      targetId: runId,
      metadata: { procedureId: run.procedure_id, procedureVersion: run.procedure_version, reason },
    });
    return this.toDto(updated, configVersion.config);
  }

  async pauseRun(workspaceId: WorkspaceId, runId: string, actor: UserId) {
    const run = await this.repository.findRun(workspaceId, runId);
    if (run === null) throw new AppError('not_found');
    if (isTerminal(run.status)) return this.getRun(workspaceId, runId);
    const version = await this.repository.findVersion(
      workspaceId,
      run.procedure_id,
      run.procedure_version,
    );
    if (version === null) throw new AppError('not_found');
    const updated = await this.transition(run, this.openVariables(run), {
      currentStep: run.current_step,
      status: 'paused',
      verificationStatus: run.verification_status,
      pendingActionRunId: run.pending_action_run_id,
      outcome: run.outcome,
      leaseExpiresAt: null,
      event: 'paused',
      actorUserId: actor,
    });
    if (updated === null) throw new AppError('conflict');
    return this.toDto(updated, version.config);
  }

  async resumeRun(workspaceId: WorkspaceId, runId: string, actor: UserId) {
    const run = await this.repository.findRun(workspaceId, runId);
    if (run === null) throw new AppError('not_found');
    if (run.status !== 'paused' && run.status !== 'waiting_external')
      throw new AppError('conflict');
    const version = await this.repository.findVersion(
      workspaceId,
      run.procedure_id,
      run.procedure_version,
    );
    if (version === null) throw new AppError('not_found');
    const control = await this.repository.getControl(workspaceId, run.bot_id);
    const procedure = await this.repository.findForBot(workspaceId, run.bot_id, run.procedure_id);
    if (control?.enabled !== true || procedure?.enabled !== true) throw new AppError('forbidden');
    const resumedExternalWait = run.status === 'waiting_external';
    const updated = await this.transition(run, this.openVariables(run), {
      currentStep: run.current_step + (resumedExternalWait ? 1 : 0),
      status: 'running',
      verificationStatus: run.verification_status,
      pendingActionRunId: run.pending_action_run_id,
      outcome: run.outcome,
      leaseExpiresAt: new Date(0),
      externalWaitEventType: null,
      nextDueAt: null,
      event: resumedExternalWait ? 'external_wait_skipped_by_agent' : 'resumed',
      actorUserId: actor,
    });
    if (updated === null) throw new AppError('conflict');
    return this.toDto(updated, version.config);
  }

  async completeRun(workspaceId: WorkspaceId, runId: string, actor: UserId) {
    const run = await this.repository.findRun(workspaceId, runId);
    if (run === null) throw new AppError('not_found');
    if (isTerminal(run.status)) return this.getRun(workspaceId, runId);
    const version = await this.repository.findVersion(
      workspaceId,
      run.procedure_id,
      run.procedure_version,
    );
    if (version === null) throw new AppError('not_found');
    const updated = await this.transition(run, this.openVariables(run), {
      currentStep: run.current_step,
      status: 'completed',
      verificationStatus: run.verification_status,
      pendingActionRunId: run.pending_action_run_id,
      outcome: 'agent_completed',
      leaseExpiresAt: null,
      externalWaitEventType: null,
      nextDueAt: null,
      event: 'agent_completed',
      actorUserId: actor,
    });
    if (updated === null) throw new AppError('conflict');
    await this.audit.record({
      workspaceId,
      actorUserId: actor,
      action: 'bot.procedure_run_completed_by_agent',
      targetType: 'bot_procedure_run',
      targetId: runId,
      metadata: { procedureId: run.procedure_id, procedureVersion: run.procedure_version },
    });
    return this.toDto(updated, version.config);
  }

  async decideApproval(workspaceId: WorkspaceId, runId: string, actor: UserId, approved: boolean) {
    const run = await this.repository.findRun(workspaceId, runId);
    if (run === null) throw new AppError('not_found');
    if (run.status !== 'waiting_approval') throw new AppError('conflict');
    const version = await this.repository.findVersion(
      workspaceId,
      run.procedure_id,
      run.procedure_version,
    );
    if (version === null) throw new AppError('not_found');

    if (run.pending_action_run_id !== null) {
      const actionRun = await this.actions.getRun(workspaceId, run.pending_action_run_id);
      if (actionRun.status !== 'pending_approval') throw new AppError('conflict');
      await this.actions.decideApproval(workspaceId, actionRun.id, actor, approved);
      if (approved) await this.actions.executeRun(workspaceId, actionRun.id);
    }

    const variables = this.openVariables(run);
    const isActionApproval = run.pending_action_run_id !== null;
    const updated = await this.transition(run, variables, {
      currentStep: isActionApproval || !approved ? run.current_step : run.current_step + 1,
      status: approved ? 'running' : 'cancelled',
      verificationStatus: run.pending_action_run_id === null ? run.verification_status : 'pending',
      pendingActionRunId: run.pending_action_run_id,
      outcome: approved ? null : 'approval_denied',
      leaseExpiresAt: new Date(0),
      event: approved ? 'approval_granted' : 'approval_denied',
      actorUserId: actor,
      metadata: { procedureId: run.procedure_id, procedureVersion: run.procedure_version },
    });
    if (updated === null) throw new AppError('conflict');
    await this.audit.record({
      workspaceId,
      actorUserId: actor,
      action: approved ? 'bot.procedure_run_approved' : 'bot.procedure_run_rejected',
      targetType: 'bot_procedure_run',
      targetId: runId,
      metadata: { procedureId: run.procedure_id, procedureVersion: run.procedure_version },
    });
    return this.toDto(updated, version.config);
  }

  private async resumeActive(
    input: ProcedureTurnInput,
    run: ProcedureRunRow,
    version: ProcedureVersionRow,
    message: string,
  ): Promise<ProcedureTurnResult | null> {
    if (cancellation(message)) {
      input.onStarted?.();
      const updated = await this.transition(run, this.openVariables(run), {
        currentStep: run.current_step,
        status: 'cancelled',
        verificationStatus: run.verification_status,
        pendingActionRunId: run.pending_action_run_id,
        outcome: 'visitor_cancelled',
        leaseExpiresAt: null,
        event: 'visitor_cancelled',
      });
      return this.result(updated ?? run, version, "I've stopped that task.", false, [], null);
    }
    if (isSideQuestion(message)) return null;
    input.onStarted?.();
    if (run.status === 'paused') {
      return this.result(
        run,
        version,
        'That task is paused. A teammate can resume it from the inbox.',
        true,
        [],
        null,
      );
    }
    if (run.deadline.getTime() <= Date.now()) {
      const updated = await this.transition(run, this.openVariables(run), {
        currentStep: run.current_step,
        status: 'handed_off',
        verificationStatus: run.verification_status,
        pendingActionRunId: run.pending_action_run_id,
        outcome: 'deadline_exceeded',
        leaseExpiresAt: null,
        event: 'deadline_exceeded',
      });
      return this.result(
        updated ?? run,
        version,
        'This task took too long to complete, so I have sent it to a teammate.',
        true,
        [],
        null,
      );
    }
    const variables = this.openVariables(run);
    if (run.status === 'waiting_input') {
      const step = version.config.steps[run.current_step];
      if (step?.type !== 'collect')
        return this.failClosed(input, run, 'The saved task state is invalid.');
      const definition = version.config.variables.find(
        (candidate) => candidate.name === step.variable,
      );
      if (definition === undefined)
        return this.failClosed(input, run, 'The saved task input is invalid.');
      const value = parseVariable(definition, message);
      if (value === null) {
        return this.result(
          run,
          version,
          `${step.prompt} You can ask another question by starting it with “?”.`,
          false,
          [],
          null,
        );
      }
      variables.values[step.variable] = value;
      const updated = await this.transition(run, variables, {
        currentStep: run.current_step + 1,
        status: 'running',
        verificationStatus: run.verification_status,
        pendingActionRunId: run.pending_action_run_id,
        outcome: run.outcome,
        leaseExpiresAt: new Date(Date.now() + 120_000),
        event: 'input_collected',
        metadata: { variable: step.variable },
      });
      if (updated === null)
        return this.result(
          run,
          version,
          'I’m still processing the previous step. Please try again shortly.',
          false,
          [],
          null,
        );
      return this.drive(input, updated, version, [], null);
    }
    if (run.status === 'waiting_confirmation') {
      const decision = affirmative(message);
      if (decision === false) {
        const updated = await this.transition(run, variables, {
          currentStep: run.current_step,
          status: 'cancelled',
          verificationStatus: run.verification_status,
          pendingActionRunId: run.pending_action_run_id,
          outcome: 'visitor_declined',
          leaseExpiresAt: null,
          event: 'visitor_declined',
        });
        return this.result(
          updated ?? run,
          version,
          "Understood. I haven't made the change.",
          false,
          [],
          null,
        );
      }
      if (decision !== true) {
        const step = version.config.steps[run.current_step];
        const prompt =
          step?.type === 'confirm'
            ? `${step.prompt} Please reply “yes” or “no”.`
            : 'Please reply “yes” or “no”.';
        return this.result(run, version, prompt, false, [], null);
      }
      const updated = await this.transition(run, variables, {
        currentStep: run.current_step + 1,
        status: 'running',
        verificationStatus: run.verification_status,
        pendingActionRunId: run.pending_action_run_id,
        outcome: run.outcome,
        leaseExpiresAt: new Date(Date.now() + 120_000),
        event: 'visitor_confirmed',
      });
      if (updated === null)
        return this.result(
          run,
          version,
          'I’m still processing the previous step. Please try again shortly.',
          false,
          [],
          null,
        );
      return this.drive(input, updated, version, [], null);
    }
    if (run.status === 'waiting_approval') {
      return this.result(
        run,
        version,
        'This task is waiting for a teammate’s approval. I’ll continue when they review it.',
        false,
        [],
        null,
      );
    }
    if (run.status === 'waiting_external') {
      return this.result(
        run,
        version,
        'I’m waiting for an update before continuing this task. A teammate can resume or finish it from the inbox.',
        false,
        [],
        null,
      );
    }
    if (run.status === 'running') {
      if (run.lease_expires_at !== null && run.lease_expires_at.getTime() > Date.now()) {
        return this.result(
          run,
          version,
          'I’m still working on that task. Please try again shortly.',
          false,
          [],
          null,
        );
      }
      const claimed = await this.transition(run, variables, {
        currentStep: run.current_step,
        status: 'running',
        verificationStatus: run.verification_status,
        pendingActionRunId: run.pending_action_run_id,
        outcome: run.outcome,
        leaseExpiresAt: new Date(Date.now() + 120_000),
        event: 'resumed_after_lease',
      });
      if (claimed === null)
        return this.result(
          run,
          version,
          'I’m still processing the previous step. Please try again shortly.',
          false,
          [],
          null,
        );
      return this.drive(input, claimed, version, [], null);
    }
    return null;
  }

  private async drive(
    input: ProcedureTurnInput,
    initial: ProcedureRunRow,
    version: ProcedureVersionRow,
    calls: TraceToolCall[],
    toolTurnId: string | null,
  ): Promise<ProcedureTurnResult> {
    let run = initial;
    const config = version.config;
    const variables = this.openVariables(run);
    for (let transitions = 0; transitions < 20; transitions += 1) {
      if (input.signal.aborted) throw new AppError('internal_error');
      if (run.deadline.getTime() <= Date.now()) {
        const updated = await this.transition(run, variables, {
          currentStep: run.current_step,
          status: 'handed_off',
          verificationStatus: run.verification_status,
          pendingActionRunId: run.pending_action_run_id,
          outcome: 'deadline_exceeded',
          leaseExpiresAt: null,
          event: 'deadline_exceeded',
        });
        return this.result(
          updated ?? run,
          version,
          'This task took too long to complete, so I have sent it to a teammate.',
          true,
          calls,
          toolTurnId,
        );
      }
      const step = config.steps[run.current_step];
      if (step === undefined)
        return this.failClosed(input, run, 'The saved task has no next step.');

      if (step.type === 'collect') {
        const updated = await this.transition(run, variables, {
          currentStep: run.current_step,
          status: 'waiting_input',
          verificationStatus: run.verification_status,
          pendingActionRunId: run.pending_action_run_id,
          outcome: run.outcome,
          leaseExpiresAt: null,
          event: 'waiting_for_input',
          metadata: { variable: step.variable },
        });
        return this.result(updated ?? run, version, step.prompt, false, calls, toolTurnId);
      }

      if (step.type === 'confirm') {
        const updated = await this.transition(run, variables, {
          currentStep: run.current_step,
          status: 'waiting_confirmation',
          verificationStatus: run.verification_status,
          pendingActionRunId: run.pending_action_run_id,
          outcome: run.outcome,
          leaseExpiresAt: null,
          event: 'waiting_for_confirmation',
        });
        return this.result(
          updated ?? run,
          version,
          `${step.prompt} Please reply “yes” or “no”.`,
          false,
          calls,
          toolTurnId,
        );
      }

      if (step.type === 'approve') {
        const updated = await this.transition(run, variables, {
          currentStep: run.current_step,
          status: 'waiting_approval',
          verificationStatus: run.verification_status,
          pendingActionRunId: null,
          outcome: run.outcome,
          leaseExpiresAt: null,
          event: 'waiting_for_approval',
        });
        return this.result(
          updated ?? run,
          version,
          'I’ve sent this step to a teammate for approval.',
          false,
          calls,
          toolTurnId,
        );
      }

      if (step.type === 'wait') {
        const timeout = Date.now() + step.timeoutMinutes * 60_000;
        const due = new Date(Math.min(timeout, run.deadline.getTime()));
        const updated = await this.transition(run, variables, {
          currentStep: run.current_step,
          status: 'waiting_external',
          verificationStatus: run.verification_status,
          pendingActionRunId: run.pending_action_run_id,
          outcome: run.outcome,
          leaseExpiresAt: null,
          externalWaitEventType: step.eventType,
          nextDueAt: due,
          retryCount: 0,
          retryBudget: step.retryBudget,
          event: 'waiting_for_external_event',
          metadata: { eventType: step.eventType, dueAt: due.toISOString() },
        });
        return this.result(
          updated ?? run,
          version,
          'I’m waiting for an update before continuing this task.',
          false,
          calls,
          toolTurnId,
        );
      }

      if (step.type === 'condition') {
        const target = compareCondition(step, variables.values) ? step.thenStep : step.elseStep;
        const updated = await this.transition(run, variables, {
          currentStep: target,
          status: 'running',
          verificationStatus: run.verification_status,
          pendingActionRunId: run.pending_action_run_id,
          outcome: run.outcome,
          leaseExpiresAt: new Date(Date.now() + 120_000),
          event: 'condition_evaluated',
          metadata: { variable: step.variable, selectedStep: target },
        });
        if (updated === null)
          return this.result(
            run,
            version,
            'I’m still processing the previous step. Please try again shortly.',
            false,
            calls,
            toolTurnId,
          );
        run = updated;
        continue;
      }

      if (step.type === 'read') {
        let tool: BotToolDto;
        try {
          tool = await this.tools.get(input.workspaceId, input.botId, step.toolId);
        } catch {
          return this.handoff(
            input,
            run,
            version,
            variables,
            'I could not verify the details for this task, so I have sent it to a teammate.',
            'tool_unavailable',
            calls,
            toolTurnId,
          );
        }
        if (!tool.enabled || tool.version !== step.toolVersion) {
          return this.handoff(
            input,
            run,
            version,
            variables,
            'A configured lookup changed, so I have sent this task to a teammate.',
            'stale_tool_version',
            calls,
            toolTurnId,
          );
        }
        const arguments_ = this.resolveBindings(step.arguments, variables.values);
        const turnId = toolTurnId ?? newId();
        const before = calls.length;
        let result: Record<string, unknown>;
        try {
          result = await this.tools.executeByName(
            input.workspaceId,
            input.botId,
            input.conversationId,
            turnId,
            tool.id,
            tool.name,
            tool.version,
            arguments_,
            input.identity,
            input.signal,
            calls,
          );
        } catch {
          input.signal.throwIfAborted();
          return this.handoff(
            input,
            run,
            version,
            variables,
            'I could not verify the details for this task, so I have sent it to a teammate.',
            'tool_failed',
            calls,
            toolTurnId,
          );
        }
        toolTurnId = turnId;
        const output = result[step.outputField];
        const definition = config.variables.find(
          (candidate) => candidate.name === step.outputVariable,
        );
        if (definition === undefined || !this.isScalar(output)) {
          return this.handoff(
            input,
            run,
            version,
            variables,
            'A lookup returned data this task cannot safely use.',
            'invalid_lookup_result',
            calls,
            toolTurnId,
          );
        }
        const parsedOutput = parseVariable(
          definition,
          typeof output === 'string' ? output : String(output),
        );
        if (parsedOutput === null) {
          return this.handoff(
            input,
            run,
            version,
            variables,
            'A lookup returned data this task cannot safely use.',
            'invalid_lookup_result',
            calls,
            toolTurnId,
          );
        }
        variables.values[step.outputVariable] =
          typeof output === 'boolean' || typeof output === 'number' ? output : parsedOutput;
        const updated = await this.transition(run, variables, {
          currentStep: run.current_step + 1,
          status: 'running',
          verificationStatus: run.verification_status,
          pendingActionRunId: run.pending_action_run_id,
          outcome: run.outcome,
          leaseExpiresAt: new Date(Date.now() + 120_000),
          event: 'lookup_completed',
          metadata: {
            toolId: tool.id,
            outputFields: Object.keys(result).slice(0, 20),
            addedCall: calls.length > before,
          },
        });
        if (updated === null)
          return this.result(
            run,
            version,
            'I’m still processing the previous step. Please try again shortly.',
            false,
            calls,
            toolTurnId,
          );
        run = updated;
        continue;
      }

      if (step.type === 'act') {
        const control = await this.repository.getControl(input.workspaceId, input.botId);
        if (control?.enabled !== true) {
          return this.handoff(
            input,
            run,
            version,
            variables,
            'Task automation is paused. I’ve sent your request to a teammate.',
            'procedure_control_disabled',
            calls,
            toolTurnId,
          );
        }
        let action: BotActionDto;
        try {
          action = await this.actionDefinitions.get(input.workspaceId, input.botId, step.actionId);
        } catch {
          return this.handoff(
            input,
            run,
            version,
            variables,
            'A configured change is unavailable, so I have sent this task to a teammate.',
            'action_unavailable',
            calls,
            toolTurnId,
          );
        }
        if (!action.enabled || action.version !== step.actionVersion) {
          return this.handoff(
            input,
            run,
            version,
            variables,
            'A configured change has been updated, so I have sent this task to a teammate.',
            'stale_action_version',
            calls,
            toolTurnId,
          );
        }
        let actionRun: BotActionRunDto;
        try {
          actionRun = await this.actions.prepareRun({
            workspaceId: input.workspaceId,
            botId: input.botId,
            actionId: step.actionId,
            contactId: input.contactId,
            conversationId: asConversationId(input.conversationId),
            idempotencyKey: `procedure:${run.id}:${String(run.current_step)}`,
            arguments: this.resolveBindings(step.arguments, variables.values),
            procedureRunId: run.id,
          });
        } catch {
          input.signal.throwIfAborted();
          return this.handoff(
            input,
            run,
            version,
            variables,
            'I could not verify that this change is allowed, so I have sent it to a teammate.',
            'action_precondition_failed',
            calls,
            toolTurnId,
          );
        }
        if (actionRun.actionVersion !== step.actionVersion) {
          return this.handoff(
            input,
            run,
            version,
            variables,
            'A configured change has been updated, so I have sent this task to a teammate.',
            'stale_action_version',
            calls,
            toolTurnId,
            actionRun.id,
            'unknown',
          );
        }
        let actionStatus = actionRun.status;
        if (actionStatus === 'pending_confirmation') {
          const confirmed = await this.actions.confirmRun(
            input.workspaceId,
            actionRun.id,
            input.contactId,
            input.botId,
          );
          actionStatus = confirmed.status;
        }
        if (actionStatus === 'pending_approval') {
          const updated = await this.transition(run, variables, {
            currentStep: run.current_step,
            status: 'waiting_approval',
            verificationStatus: 'pending',
            pendingActionRunId: actionRun.id,
            outcome: null,
            leaseExpiresAt: null,
            event: 'action_waiting_for_approval',
            metadata: { actionId: step.actionId, actionVersion: step.actionVersion },
          });
          return this.result(
            updated ?? run,
            version,
            'This change needs a teammate’s approval. I’ll continue after they review it.',
            false,
            calls,
            toolTurnId,
          );
        }
        let completed = actionRun;
        if (actionStatus === 'ready')
          completed = await this.actions.executeRun(input.workspaceId, actionRun.id);
        if (completed.status === 'verified') {
          const updated = await this.transition(run, variables, {
            currentStep: run.current_step + 1,
            status: 'running',
            verificationStatus: 'verified',
            pendingActionRunId: completed.id,
            outcome: null,
            leaseExpiresAt: new Date(Date.now() + 120_000),
            event: 'action_verified',
            metadata: { actionId: step.actionId, actionVersion: step.actionVersion },
          });
          if (updated === null)
            return this.result(
              run,
              version,
              'I’m still processing the previous step. Please try again shortly.',
              false,
              calls,
              toolTurnId,
            );
          run = updated;
          continue;
        }
        const outcome =
          completed.status === 'unknown'
            ? 'unknown'
            : completed.status === 'failed'
              ? 'failed'
              : 'not_completed';
        const verification =
          completed.status === 'unknown'
            ? 'unknown'
            : completed.status === 'failed'
              ? 'failed'
              : 'pending';
        return this.handoff(
          input,
          run,
          version,
          variables,
          'I could not verify that change, so I have sent this task to a teammate.',
          outcome,
          calls,
          toolTurnId,
          completed.id,
          verification,
        );
      }

      if (step.type === 'verify') {
        if (run.pending_action_run_id === null) {
          return this.handoff(
            input,
            run,
            version,
            variables,
            'I could not find a verified action result, so I have sent this task to a teammate.',
            'missing_action_receipt',
            calls,
            toolTurnId,
          );
        }
        const actionRun = await this.actions.getRun(input.workspaceId, run.pending_action_run_id);
        if (actionRun.status === 'verified') {
          const updated = await this.transition(run, variables, {
            currentStep: run.current_step + 1,
            status: 'running',
            verificationStatus: 'verified',
            pendingActionRunId: actionRun.id,
            outcome: null,
            leaseExpiresAt: new Date(Date.now() + 120_000),
            event: 'verification_confirmed',
            metadata: { actionRunId: actionRun.id },
          });
          if (updated === null)
            return this.result(
              run,
              version,
              'I’m still processing the previous step. Please try again shortly.',
              false,
              calls,
              toolTurnId,
            );
          run = updated;
          continue;
        }
        if (
          actionRun.status === 'pending_approval' ||
          actionRun.status === 'pending_confirmation' ||
          actionRun.status === 'ready' ||
          actionRun.status === 'running'
        ) {
          const status = actionRun.status === 'pending_approval' ? 'waiting_approval' : 'running';
          const updated = await this.transition(run, variables, {
            currentStep: run.current_step,
            status,
            verificationStatus: 'pending',
            pendingActionRunId: actionRun.id,
            outcome: null,
            leaseExpiresAt: status === 'running' ? new Date(Date.now() + 120_000) : null,
            event: 'verification_pending',
          });
          return this.result(
            updated ?? run,
            version,
            'I’m waiting for the action result before I can confirm completion.',
            false,
            calls,
            toolTurnId,
          );
        }
        const verification = actionRun.status === 'unknown' ? 'unknown' : 'failed';
        return this.handoff(
          input,
          run,
          version,
          variables,
          'I could not verify that change, so I have sent this task to a teammate.',
          verification,
          calls,
          toolTurnId,
          actionRun.id,
          verification,
        );
      }

      if (step.type === 'finish') {
        const updated = await this.transition(run, variables, {
          currentStep: run.current_step,
          status: 'completed',
          verificationStatus:
            run.pending_action_run_id === null ? run.verification_status : 'verified',
          pendingActionRunId: run.pending_action_run_id,
          outcome: 'completed',
          leaseExpiresAt: null,
          event: 'completed',
        });
        return this.result(updated ?? run, version, step.message, false, calls, toolTurnId);
      }

      const updated = await this.transition(run, variables, {
        currentStep: run.current_step,
        status: 'handed_off',
        verificationStatus: run.verification_status,
        pendingActionRunId: run.pending_action_run_id,
        outcome: 'handed_off',
        leaseExpiresAt: null,
        event: 'handed_off',
      });
      return this.result(updated ?? run, version, step.message, true, calls, toolTurnId);
    }
    return this.handoff(
      input,
      run,
      version,
      variables,
      'This task reached its step limit, so I have sent it to a teammate.',
      'step_limit',
      calls,
      toolTurnId,
    );
  }

  private async handoff(
    input: ProcedureTurnInput,
    run: ProcedureRunRow,
    version: ProcedureVersionRow,
    variables: ProcedureVariables,
    message: string,
    outcome: string,
    calls: TraceToolCall[],
    toolTurnId: string | null,
    pendingActionRunId = run.pending_action_run_id,
    verificationStatus: ProcedureRunRow['verification_status'] = run.verification_status,
  ): Promise<ProcedureTurnResult> {
    const updated = await this.transition(run, variables, {
      currentStep: run.current_step,
      status: 'handed_off',
      verificationStatus,
      pendingActionRunId,
      outcome,
      leaseExpiresAt: null,
      event: 'handed_off',
      metadata: { reason: outcome },
    });
    return this.result(updated ?? run, version, message, true, calls, toolTurnId);
  }

  private async failClosed(
    input: ProcedureTurnInput,
    run: ProcedureRunRow,
    message: string,
  ): Promise<ProcedureTurnResult> {
    const version = await this.repository.findVersion(
      input.workspaceId,
      run.procedure_id,
      run.procedure_version,
    );
    if (version === null) throw new AppError('internal_error');
    return this.handoff(
      input,
      run,
      version,
      this.openVariables(run),
      message,
      'invalid_saved_procedure',
      [],
      null,
    );
  }

  private async transition(
    run: ProcedureRunRow,
    variables: ProcedureVariables,
    state: {
      currentStep: number;
      status: ProcedureStatus;
      verificationStatus: ProcedureRunRow['verification_status'];
      pendingActionRunId: string | null;
      outcome: string | null;
      leaseExpiresAt: Date | null;
      externalWaitEventType?: string | null;
      nextDueAt?: Date | null;
      retryCount?: number;
      retryBudget?: number;
      event: string;
      actorUserId?: string | null;
      metadata?: Record<string, unknown>;
    },
  ): Promise<ProcedureRunRow | null> {
    return this.repository.transitionRun({
      workspaceId: run.workspace_id as WorkspaceId,
      runId: run.id,
      expectedVersion: run.version,
      currentStep: state.currentStep,
      variables: this.secrets.seal(JSON.stringify(variables)),
      status: state.status,
      verificationStatus: state.verificationStatus,
      pendingActionRunId: state.pendingActionRunId,
      outcome: state.outcome,
      leaseExpiresAt: state.leaseExpiresAt,
      externalWaitEventType: state.externalWaitEventType ?? null,
      nextDueAt: state.nextDueAt ?? null,
      retryCount: state.retryCount ?? run.retry_count ?? 0,
      retryBudget: state.retryBudget ?? run.retry_budget ?? 3,
      event: state.event,
      ...(state.actorUserId === undefined ? {} : { actorUserId: state.actorUserId }),
      ...(state.metadata === undefined ? {} : { metadata: state.metadata }),
    });
  }

  private openVariables(run: ProcedureRunRow): ProcedureVariables {
    try {
      const value: unknown = JSON.parse(
        this.secrets.open({
          ciphertext: run.variables_ciphertext,
          iv: run.variables_iv,
          tag: run.variables_tag,
          keyVersion: run.variables_key_version,
        }),
      );
      if (value === null || typeof value !== 'object' || !('values' in value))
        throw new Error('invalid procedure variables');
      const values = value.values;
      if (values === null || typeof values !== 'object' || Array.isArray(values))
        throw new Error('invalid procedure values');
      return { values: values as Record<string, string | number | boolean> };
    } catch {
      throw new AppError('internal_error');
    }
  }

  private toDto(run: ProcedureRunRow, config: ProcedureConfig): ProcedureRunDto {
    const variables = this.openVariables(run).values;
    const redacted: Record<string, string | number | boolean> = {};
    for (const [name, value] of Object.entries(variables)) {
      const definition = config.variables.find((variable) => variable.name === name);
      redacted[name] = definition?.sensitive === true ? '[hidden]' : value;
    }
    const step = config.steps[Math.min(run.current_step, config.steps.length - 1)];
    return procedureRunDtoSchema.parse({
      id: run.id,
      botId: run.bot_id,
      procedureId: run.procedure_id,
      procedureName: config.name,
      procedureVersion: run.procedure_version,
      conversationId: run.conversation_id,
      currentStep: run.current_step,
      stepType: step?.type ?? 'finish',
      variables: redacted,
      status: run.status,
      verificationStatus: run.verification_status,
      pendingActionRunId: run.pending_action_run_id,
      deadline: run.deadline.toISOString(),
      nextDueAt: run.next_due_at?.toISOString() ?? null,
      retryCount: run.retry_count ?? 0,
      retryBudget: run.retry_budget ?? 3,
      followUpEnabled: run.follow_up_enabled === true,
      outcome: run.outcome,
      version: run.version,
      updatedAt: run.updated_at.toISOString(),
    });
  }

  private async toDtoWithEvidence(
    workspaceId: WorkspaceId,
    run: ProcedureRunRow,
    config: ProcedureConfig,
  ): Promise<ProcedureRunDto> {
    const dto = this.toDto(run, config);
    if (run.pending_action_run_id === null) return dto;
    try {
      const action = await this.actions.getRun(workspaceId, run.pending_action_run_id);
      if (action.receipt === undefined) return dto;
      return procedureRunDtoSchema.parse({
        ...dto,
        actionReceipt: {
          actionId: action.receipt.actionId,
          actionVersion: action.receipt.actionVersion,
          status: action.receipt.status,
          evidenceSource: action.receipt.evidenceSource,
          upstreamStatus: action.receipt.upstreamStatus,
          verifiedAt: action.receipt.verifiedAt,
          result: action.receipt.result,
        },
      });
    } catch {
      // The run remains inspectable if receipt retention or a concurrent deletion removed it.
      return dto;
    }
  }

  private result(
    run: ProcedureRunRow,
    version: ProcedureVersionRow,
    message: string,
    handoff: boolean,
    toolCalls: TraceToolCall[],
    toolTurnId: string | null,
  ): ProcedureTurnResult {
    return {
      message,
      runId: run.id,
      procedureId: run.procedure_id,
      procedureVersion: run.procedure_version,
      status: run.status,
      handoff,
      toolCalls,
      toolTurnId,
    };
  }

  private resolveBindings(
    bindings: Record<
      string,
      | { source: 'variable'; variable: string }
      | { source: 'constant'; value: string | number | boolean }
    >,
    variables: Record<string, string | number | boolean>,
  ): Record<string, string | number | boolean> {
    const result: Record<string, string | number | boolean> = {};
    for (const [name, binding] of Object.entries(bindings)) {
      const value = binding.source === 'constant' ? binding.value : variables[binding.variable];
      if (value === undefined) throw new AppError('validation_failed');
      result[name] = value;
    }
    return result;
  }

  private isScalar(value: unknown): value is string | number | boolean {
    return (
      typeof value === 'string' ||
      (typeof value === 'number' && Number.isFinite(value)) ||
      typeof value === 'boolean'
    );
  }
}
