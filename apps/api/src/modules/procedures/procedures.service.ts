// SPDX-License-Identifier: AGPL-3.0-only
import { Inject, Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import type { ZodError } from 'zod';

import {
  createProcedureConfigSchema,
  procedureControlSchema,
  procedureDetailSchema,
  procedureDtoSchema,
  procedureSimulationReportSchema,
  type ProcedureConfig,
  type ProcedureSimulationReport,
} from '@app/shared';

import { SecretBox } from '../../common/crypto';
import { AppError } from '../../common/errors';
import { newId } from '../../common/ids';
import { AUDIT_LOG, type AuditWriter } from '../../common/ports/audit';
import type { UserId, WorkspaceId } from '../../db/ids';
import { isUniqueViolation } from '../../db/postgres-errors';
import { ActionsService } from '../actions';
import { BotsService } from '../bots';
import { ToolsService } from '../tools';
import { simulateProcedureScenario } from './procedure-simulator';
import {
  ProceduresRepository,
  ProcedureDraftConflictError,
  ProcedureNotFoundError,
  type ProcedureRow,
} from './procedures.repository';

function iso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function validationError(error: ZodError): AppError {
  return new AppError('validation_failed', {
    details: error.issues.map((issue) => ({
      path: issue.path.map(String).join('.'),
      message: issue.message,
    })),
  });
}

function toDto(row: ProcedureRow) {
  return procedureDtoSchema.parse({
    id: row.id,
    botId: row.bot_id,
    name: row.name,
    draftVersion: row.draft_version,
    publishedVersion: row.published_version,
    enabled: row.enabled,
    updatedAt: iso(row.updated_at),
  });
}

function configFrom(value: unknown): ProcedureConfig {
  const parsed = createProcedureConfigSchema.safeParse(value);
  if (!parsed.success) throw validationError(parsed.error);
  return parsed.data;
}

function comparableType(type: string): 'string' | 'number' | 'boolean' {
  if (type === 'number') return 'number';
  if (type === 'boolean') return 'boolean';
  return 'string';
}

function bindingType(
  binding: { source: 'variable'; variable: string } | { source: 'constant'; value: unknown },
  config: ProcedureConfig,
): 'string' | 'number' | 'boolean' | null {
  if (binding.source === 'constant') {
    const type = typeof binding.value;
    return type === 'string' || type === 'number' || type === 'boolean' ? type : null;
  }
  const variable = config.variables.find((candidate) => candidate.name === binding.variable);
  return variable === undefined ? null : comparableType(variable.type);
}

function diffValues(
  from: unknown,
  to: unknown,
  path = '',
): { path: string; from: unknown; to: unknown }[] {
  if (JSON.stringify(from) === JSON.stringify(to)) return [];
  if (
    from !== null &&
    to !== null &&
    typeof from === 'object' &&
    typeof to === 'object' &&
    !Array.isArray(from) &&
    !Array.isArray(to)
  ) {
    const left = from as Record<string, unknown>;
    const right = to as Record<string, unknown>;
    const keys = new Set([...Object.keys(left), ...Object.keys(right)]);
    return [...keys].flatMap((key) =>
      diffValues(left[key], right[key], path ? `${path}.${key}` : key),
    );
  }
  return [{ path: path || '$', from, to }];
}

@Injectable()
export class ProceduresService {
  constructor(
    private readonly ds: DataSource,
    private readonly bots: BotsService,
    private readonly tools: ToolsService,
    private readonly actions: ActionsService,
    private readonly repository: ProceduresRepository,
    @Inject(AUDIT_LOG) private readonly audit: AuditWriter,
    private readonly secrets: SecretBox,
  ) {}

  async list(workspaceId: WorkspaceId, botId: string) {
    await this.bots.get(workspaceId, botId);
    return (await this.repository.listForBot(workspaceId, botId)).map(toDto);
  }

  async get(workspaceId: WorkspaceId, botId: string, procedureId: string) {
    await this.bots.get(workspaceId, botId);
    const row = await this.repository.findForBot(workspaceId, botId, procedureId);
    if (row === null) throw new AppError('not_found');
    const versions = await this.repository.listVersions(workspaceId, procedureId);
    const detail = procedureDetailSchema.safeParse({
      ...toDto(row),
      draft:
        row.draft_version === null
          ? null
          : (() => {
              const version = versions.find((candidate) => candidate.version === row.draft_version);
              return version === undefined
                ? null
                : { version: version.version, config: version.config };
            })(),
      versions: versions.map((version) => ({
        version: version.version,
        config: version.config,
        createdAt: iso(version.created_at),
      })),
    });
    if (!detail.success) throw validationError(detail.error);
    return detail.data;
  }

  async create(workspaceId: WorkspaceId, botId: string, input: unknown, actor: UserId) {
    await this.bots.get(workspaceId, botId);
    const config = configFrom(input);
    try {
      const row = await this.repository.transaction(async (manager) => {
        const created = await this.repository.createProcedure(manager, {
          id: newId(),
          workspaceId,
          botId,
          name: config.name,
          config,
          actorUserId: actor,
        });
        await this.audit.record(
          {
            workspaceId,
            actorUserId: actor,
            action: 'bot.procedure_created',
            targetType: 'bot_procedure',
            targetId: created.id,
            metadata: { botId, name: config.name, draftVersion: 1 },
          },
          manager,
        );
        return created;
      });
      return toDto(row);
    } catch (error) {
      if (isUniqueViolation(error)) throw new AppError('conflict', { cause: error });
      throw error;
    }
  }

  async saveDraft(
    workspaceId: WorkspaceId,
    botId: string,
    procedureId: string,
    input: unknown,
    actor: UserId,
  ) {
    await this.bots.get(workspaceId, botId);
    const config = configFrom(input);
    try {
      const row = await this.repository.transaction(async (manager) => {
        const updated = await this.repository.saveDraft(manager, {
          workspaceId,
          botId,
          procedureId,
          config,
          actorUserId: actor,
        });
        await this.audit.record(
          {
            workspaceId,
            actorUserId: actor,
            action: 'bot.procedure_updated',
            targetType: 'bot_procedure',
            targetId: procedureId,
            metadata: { botId, name: config.name, draftVersion: updated.draft_version },
          },
          manager,
        );
        return updated;
      });
      return toDto(row);
    } catch (error) {
      if (error instanceof AppError) throw error;
      if (error instanceof ProcedureNotFoundError)
        throw new AppError('not_found', { cause: error });
      if (error instanceof ProcedureDraftConflictError)
        throw new AppError('conflict', { cause: error });
      if (isUniqueViolation(error)) throw new AppError('conflict', { cause: error });
      throw error;
    }
  }

  async publish(workspaceId: WorkspaceId, botId: string, procedureId: string, actor: UserId) {
    await this.bots.get(workspaceId, botId);
    const current = await this.repository.findForBot(workspaceId, botId, procedureId);
    if (current === null) throw new AppError('not_found');
    if (current.draft_version === null) throw new AppError('not_found');
    const draft = await this.repository.findVersion(
      workspaceId,
      procedureId,
      current.draft_version,
    );
    if (draft?.state !== 'draft') throw new AppError('conflict');
    await this.validateReferences(workspaceId, botId, draft.config);
    await this.assertTriggerPhrasesAvailable(workspaceId, botId, procedureId, draft.config);
    const report = await this.simulationReport(
      workspaceId,
      procedureId,
      draft.version,
      draft.config,
      current,
    );
    if (!report.passed) {
      throw new AppError('validation_failed', {
        details: report.cases.flatMap((scenario) =>
          scenario.failures.map((message) => ({
            path: `testScenarios.${scenario.name}`,
            message,
          })),
        ),
      });
    }
    let published: ProcedureRow;
    try {
      published = await this.repository.transaction(async (manager) => {
        // Serialize publication with bot deletion/config changes and procedure trigger edits.
        await manager.query('SELECT id FROM bots WHERE workspace_id = $1 AND id = $2 FOR UPDATE', [
          workspaceId,
          botId,
        ]);
        const result = await this.repository.publishDraft(
          manager,
          workspaceId,
          botId,
          procedureId,
          draft.version,
        );
        await this.audit.record(
          {
            workspaceId,
            actorUserId: actor,
            action: 'bot.procedure_published',
            targetType: 'bot_procedure',
            targetId: procedureId,
            metadata: { botId, version: result.version.version },
          },
          manager,
        );
        return result.procedure;
      });
    } catch (error) {
      if (error instanceof ProcedureNotFoundError)
        throw new AppError('not_found', { cause: error });
      if (error instanceof ProcedureDraftConflictError)
        throw new AppError('conflict', { cause: error });
      throw error;
    }
    return toDto(published);
  }

  async simulateDraft(
    workspaceId: WorkspaceId,
    botId: string,
    procedureId: string,
    actor: UserId | null = null,
  ) {
    await this.bots.get(workspaceId, botId);
    const procedure = await this.repository.findForBot(workspaceId, botId, procedureId);
    if (procedure === null) throw new AppError('not_found');
    if (procedure.draft_version === null) throw new AppError('not_found');
    const draft = await this.repository.findVersion(
      workspaceId,
      procedureId,
      procedure.draft_version,
    );
    if (draft?.state !== 'draft') throw new AppError('conflict');
    const report = await this.simulationReport(
      workspaceId,
      procedureId,
      draft.version,
      draft.config,
      procedure,
    );
    await this.repository.recordSimulationRun({
      workspaceId,
      botId,
      procedureId,
      procedureVersion: draft.version,
      passed: report.passed,
      casesTotal: report.cases.length,
      casesPassed: report.cases.filter((scenario) => scenario.passed).length,
      createdBy: actor,
    });
    return report;
  }

  async restore(
    workspaceId: WorkspaceId,
    botId: string,
    procedureId: string,
    version: number,
    actor: UserId,
  ) {
    await this.bots.get(workspaceId, botId);
    const row = await this.repository.findForBot(workspaceId, botId, procedureId);
    if (row === null) throw new AppError('not_found');
    const source = await this.repository.findVersion(workspaceId, procedureId, version);
    if (source?.state !== 'published') throw new AppError('not_found');
    const restored = await this.saveDraft(workspaceId, botId, procedureId, source.config, actor);
    await this.audit.record({
      workspaceId,
      actorUserId: actor,
      action: 'bot.procedure_restored',
      targetType: 'bot_procedure',
      targetId: procedureId,
      metadata: { botId, sourceVersion: version, draftVersion: restored.draftVersion },
    });
    return restored;
  }

  async diff(
    workspaceId: WorkspaceId,
    botId: string,
    procedureId: string,
    from: number,
    to: number,
  ) {
    await this.bots.get(workspaceId, botId);
    const row = await this.repository.findForBot(workspaceId, botId, procedureId);
    if (row === null) throw new AppError('not_found');
    const [left, right] = await Promise.all([
      this.repository.findVersion(workspaceId, procedureId, from),
      this.repository.findVersion(workspaceId, procedureId, to),
    ]);
    if (left === null || right === null) throw new AppError('not_found');
    return { fromVersion: from, toVersion: to, changes: diffValues(left.config, right.config) };
  }

  async setEnabled(
    workspaceId: WorkspaceId,
    botId: string,
    procedureId: string,
    enabled: boolean,
    actor: UserId,
  ) {
    await this.bots.get(workspaceId, botId);
    const row = await this.repository.findForBot(workspaceId, botId, procedureId);
    if (row === null) throw new AppError('not_found');
    if (enabled) {
      if (row.published_version === null) throw new AppError('conflict');
      const version = await this.repository.findVersion(
        workspaceId,
        procedureId,
        row.published_version,
      );
      if (version === null) throw new AppError('not_found');
      await this.validateReferences(workspaceId, botId, version.config);
      await this.assertTriggerPhrasesAvailable(workspaceId, botId, procedureId, version.config);
    }
    const updated = await this.repository.setEnabled(workspaceId, botId, procedureId, enabled);
    if (updated === null) throw new AppError('conflict');
    if (!enabled)
      await this.repository.pauseRunsForProcedure(workspaceId, procedureId, 'procedure_disabled');
    await this.audit.record({
      workspaceId,
      actorUserId: actor,
      action: 'bot.procedure_updated',
      targetType: 'bot_procedure',
      targetId: procedureId,
      metadata: { botId, enabled },
    });
    return toDto(updated);
  }

  async remove(
    workspaceId: WorkspaceId,
    botId: string,
    procedureId: string,
    actor: UserId,
  ): Promise<void> {
    await this.bots.get(workspaceId, botId);
    const row = await this.repository.findForBot(workspaceId, botId, procedureId);
    if (row === null) throw new AppError('not_found');
    const archived = await this.repository.archive(workspaceId, botId, procedureId);
    if (!archived) throw new AppError('not_found');
    await this.repository.pauseRunsForProcedure(workspaceId, procedureId, 'procedure_archived');
    await this.audit.record({
      workspaceId,
      actorUserId: actor,
      action: 'bot.procedure_updated',
      targetType: 'bot_procedure',
      targetId: procedureId,
      metadata: { botId, operation: 'archive' },
    });
  }

  async control(workspaceId: WorkspaceId, botId: string) {
    await this.bots.get(workspaceId, botId);
    const control = await this.repository.getControl(workspaceId, botId);
    return procedureControlSchema.parse({
      enabled: control?.enabled ?? false,
      updatedAt: control === null ? null : iso(control.updated_at),
    });
  }

  async setControl(workspaceId: WorkspaceId, botId: string, enabled: boolean, actor: UserId) {
    await this.bots.get(workspaceId, botId);
    const control = await this.repository.setControl(workspaceId, botId, enabled);
    if (!enabled) await this.repository.pauseRunsForBot(workspaceId, botId);
    await this.audit.record({
      workspaceId,
      actorUserId: actor,
      action: 'bot.procedure_control_changed',
      targetType: 'bot',
      targetId: botId,
      metadata: { enabled },
    });
    return procedureControlSchema.parse({
      enabled: control.enabled,
      updatedAt: iso(control.updated_at),
    });
  }

  private async validateReferences(
    workspaceId: WorkspaceId,
    botId: string,
    config: ProcedureConfig,
  ): Promise<void> {
    if (config.knowledgeSourceIds.length > 0) {
      const rows = await this.ds.query<{ id: string }[]>(
        `SELECT id FROM knowledge_sources
          WHERE workspace_id = $1 AND bot_id = $2 AND status = 'ready' AND id = ANY($3::uuid[])`,
        [workspaceId, botId, config.knowledgeSourceIds],
      );
      if (rows.length !== config.knowledgeSourceIds.length) throw new AppError('validation_failed');
    }

    for (const [index, step] of config.steps.entries()) {
      if (step.type === 'read') {
        const tool = await this.tools.get(workspaceId, botId, step.toolId);
        if (!tool.enabled || tool.version !== step.toolVersion)
          throw new AppError('validation_failed');
        const inputs = new Map(tool.inputs.map((field) => [field.name, field]));
        const supplied = Object.keys(step.arguments);
        if (supplied.some((name) => !inputs.has(name))) throw new AppError('validation_failed');
        if (tool.inputs.some((field) => field.required && !supplied.includes(field.name))) {
          throw new AppError('validation_failed');
        }
        for (const [name, binding] of Object.entries(step.arguments)) {
          const field = inputs.get(name);
          const actual = bindingType(binding, config);
          if (field === undefined || (actual !== null && actual !== field.type)) {
            throw new AppError('validation_failed');
          }
        }
        if (
          !tool.responseFields.some(
            (field) => field.name === step.outputField && field.visibleToVisitor,
          )
        ) {
          throw new AppError('validation_failed');
        }
        const variable = config.variables.find(
          (candidate) => candidate.name === step.outputVariable,
        );
        if (variable === undefined) throw new AppError('validation_failed');
      }
      if (step.type === 'act') {
        const action = await this.actions.get(workspaceId, botId, step.actionId);
        if (!action.enabled || action.version !== step.actionVersion)
          throw new AppError('validation_failed');
        const inputs = new Map(action.inputs.map((field) => [field.name, field]));
        const supplied = Object.keys(step.arguments);
        if (supplied.some((name) => !inputs.has(name))) throw new AppError('validation_failed');
        if (action.inputs.some((field) => field.required && !supplied.includes(field.name))) {
          throw new AppError('validation_failed');
        }
        for (const [name, binding] of Object.entries(step.arguments)) {
          const field = inputs.get(name);
          const actual = bindingType(binding, config);
          if (field === undefined || (actual !== null && actual !== field.type)) {
            throw new AppError('validation_failed');
          }
        }
        if (
          action.requiresCustomerConfirmation &&
          (index === 0 || config.steps[index - 1]?.type !== 'confirm')
        ) {
          throw new AppError('validation_failed', {
            details: [
              {
                path: `steps.${String(index)}`,
                message: 'Add a confirmation step immediately before this action.',
              },
            ],
          });
        }
      }
    }
  }

  private async assertTriggerPhrasesAvailable(
    workspaceId: WorkspaceId,
    botId: string,
    procedureId: string,
    config: ProcedureConfig,
  ): Promise<void> {
    const own = new Set(config.triggerPhrases.map((phrase) => phrase.trim().toLocaleLowerCase()));
    const existing = await this.repository.listPublishedForBot(workspaceId, botId);
    for (const candidate of existing) {
      if (candidate.procedure_id === procedureId) continue;
      const collision = candidate.config.triggerPhrases.some((phrase) =>
        own.has(phrase.trim().toLocaleLowerCase()),
      );
      if (collision) {
        throw new AppError('conflict', {
          details: [
            {
              path: 'triggerPhrases',
              message: 'A published procedure already uses this trigger phrase.',
            },
          ],
        });
      }
    }
  }

  private async simulationReport(
    workspaceId: WorkspaceId,
    procedureId: string,
    draftVersion: number,
    draftConfig: ProcedureConfig,
    procedure: ProcedureRow,
  ): Promise<ProcedureSimulationReport> {
    const scenarios = draftConfig.testScenarios ?? [];
    const baselineVersion = procedure.published_version;
    const baseline =
      baselineVersion === null
        ? null
        : await this.repository.findVersion(workspaceId, procedureId, baselineVersion);
    const cases = await Promise.all(
      scenarios.map(async (scenario) => {
        const result = await simulateProcedureScenario(draftConfig, scenario, this.secrets);
        const baselineResult =
          baseline === null
            ? null
            : (await simulateProcedureScenario(baseline.config, scenario, this.secrets)).actual;
        return { ...result, baseline: baselineResult };
      }),
    );
    if (cases.length === 0) {
      cases.push({
        name: 'scenario suite',
        passed: false,
        failures: ['Add at least one synthetic scenario before publishing.'],
        actual: {
          selected: false,
          status: null,
          actionIds: [],
          verificationStatus: 'not_started',
          finalMessage: '',
        },
        baseline: null,
      });
    }
    const actionIds = new Set(
      draftConfig.steps.flatMap((step) => (step.type === 'act' ? [step.actionId] : [])),
    );
    for (const actionId of actionIds) {
      const verified = cases.some(
        (scenario) =>
          scenario.passed &&
          scenario.actual.actionIds.includes(actionId) &&
          scenario.actual.verificationStatus === 'verified',
      );
      if (!verified) {
        const first = cases[0];
        if (first !== undefined) {
          first.passed = false;
          first.failures.push(`Add a passing scenario that verifies action ${actionId}.`);
        }
      }
    }
    return procedureSimulationReportSchema.parse({
      version: draftVersion,
      passed: cases.every((scenario) => scenario.passed),
      cases,
    });
  }
}
