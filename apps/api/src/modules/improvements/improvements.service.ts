// SPDX-License-Identifier: AGPL-3.0-only
import { createHash } from 'node:crypto';

import { Inject, Injectable } from '@nestjs/common';

import type {
  CreateImprovementSuggestionRequest,
  ImprovementGroupsQuery,
  ImprovementGroupsResponse,
  ImprovementGroupMove,
  ImprovementSuggestionDecision,
  ImprovementSuggestionLink,
  ImprovementGroupReview,
  ImprovementSuggestion,
} from '@app/shared';

import { Clock } from '../../common/clock';
import { AppError } from '../../common/errors';
import { AUDIT_LOG, type AuditWriter } from '../../common/ports/audit';
import type { UserId, WorkspaceId } from '../../db/ids';
import {
  ImprovementsRepository,
  type ImprovementGroupRow,
  type ImprovementIssueRow,
  type ImprovementSuggestionRow,
} from './improvements.repository';

const STOP_WORDS = new Set([
  'a',
  'about',
  'an',
  'and',
  'are',
  'can',
  'could',
  'do',
  'for',
  'get',
  'help',
  'how',
  'i',
  'is',
  'it',
  'me',
  'my',
  'of',
  'on',
  'please',
  'show',
  'tell',
  'that',
  'the',
  'this',
  'to',
  'want',
  'what',
  'where',
  'with',
]);

const SYNONYMS: Readonly<Record<string, string>> = {
  delivered: 'shipment',
  delivery: 'shipment',
  shipped: 'shipment',
  shipping: 'shipment',
  status: 'shipment',
  track: 'shipment',
  tracking: 'shipment',
  cancel: 'cancel',
  canceled: 'cancel',
  cancellation: 'cancel',
  cancelled: 'cancel',
  forgotten: 'password',
  forgot: 'password',
  reset: 'password',
  resetting: 'password',
  reimbursement: 'refund',
  refund: 'refund',
  refunds: 'refund',
};

export interface ImprovementGroupDraft {
  id: string;
  botId: string;
  botName: string;
  issueType: ImprovementIssueRow['issue_type'];
  label: string;
  customLabel: boolean;
  issues: ImprovementIssueRow[];
}

function tokens(text: string): Set<string> {
  const words =
    text
      .normalize('NFKC')
      .toLocaleLowerCase('en-US')
      .match(/[\p{L}\p{N}]{2,}/gu) ?? [];
  return new Set(
    words
      .map((word) => SYNONYMS[word] ?? word.replace(/s$/u, ''))
      .filter((word) => !STOP_WORDS.has(word)),
  );
}

function similarity(leftText: string, rightText: string): number {
  const left = tokens(leftText);
  const right = tokens(rightText);
  if (left.size === 0 || right.size === 0) return 0;
  let shared = 0;
  for (const token of left) if (right.has(token)) shared += 1;
  const union = left.size + right.size - shared;
  return union === 0 ? 0 : shared / union;
}

function stableGroupId(key: string): string {
  const hex = createHash('sha256').update(key).digest('hex').slice(0, 32).split('');
  hex[12] = '5';
  hex[16] = 'a';
  const value = hex.join('');
  return `${value.slice(0, 8)}-${value.slice(8, 12)}-${value.slice(12, 16)}-${value.slice(16, 20)}-${value.slice(20)}`;
}

function sourceKey(sourceType: string, sourceId: string): string {
  return `${sourceType}:${sourceId}`;
}

function automaticLabel(type: ImprovementIssueRow['issue_type']): string {
  switch (type) {
    case 'unanswered_question':
      return 'Related unanswered questions';
    case 'procedure_failure':
      return 'Related procedure failures';
    case 'repeated_handoff':
      return 'Related repeated handoffs';
    case 'customer_complaint':
      return 'Related customer complaints';
  }
}

/** Token overlap plus a small support-domain synonym map keeps clusters deterministic and editable. */
export function clusterImprovementIssues(
  issues: ImprovementIssueRow[],
  assignments: ImprovementGroupRow[],
): ImprovementGroupDraft[] {
  const assignmentBySource = new Map<string, ImprovementGroupRow>();
  for (const assignment of assignments) {
    if (assignment.source_type !== undefined && assignment.source_id !== undefined) {
      assignmentBySource.set(sourceKey(assignment.source_type, assignment.source_id), assignment);
    }
  }

  const manualGroups = new Map<string, ImprovementGroupDraft>();
  const automaticIssues: ImprovementIssueRow[] = [];
  for (const issue of issues) {
    const assignment = assignmentBySource.get(sourceKey(issue.source_type, issue.source_id));
    if (assignment?.bot_id !== issue.bot_id || assignment.issue_type !== issue.issue_type) {
      automaticIssues.push(issue);
      continue;
    }
    let group = manualGroups.get(assignment.id);
    if (group === undefined) {
      group = {
        id: assignment.id,
        botId: assignment.bot_id,
        botName: issue.bot_name,
        issueType: assignment.issue_type,
        label: assignment.label,
        customLabel: assignment.custom_label,
        issues: [],
      };
      manualGroups.set(group.id, group);
    }
    group.issues.push(issue);
  }

  const buckets = new Map<string, ImprovementIssueRow[]>();
  for (const issue of automaticIssues) {
    const procedureScope =
      issue.issue_type === 'procedure_failure' ? (issue.procedure_id ?? 'unknown') : 'all';
    const key = `${issue.bot_id}:${issue.issue_type}:${procedureScope}`;
    const bucket = buckets.get(key) ?? [];
    bucket.push(issue);
    buckets.set(key, bucket);
  }

  const automaticGroups: ImprovementGroupDraft[] = [];
  for (const [bucketKey, bucket] of buckets) {
    const clusters: ImprovementIssueRow[][] = [];
    for (const issue of [...bucket].sort((left, right) => {
      const order = left.created_at.getTime() - right.created_at.getTime();
      return order === 0 ? left.source_id.localeCompare(right.source_id) : order;
    })) {
      let best: ImprovementIssueRow[] | undefined;
      let bestScore = 0;
      for (const candidate of clusters) {
        const score = Math.max(...candidate.map((entry) => similarity(issue.text, entry.text)));
        if (score >= 0.36 && score > bestScore) {
          best = candidate;
          bestScore = score;
        }
      }
      if (best === undefined) clusters.push([issue]);
      else best.push(issue);
    }

    for (const cluster of clusters) {
      const anchor = cluster[0];
      if (anchor === undefined) continue;
      const label = anchor.text.trim().replace(/\s+/gu, ' ').slice(0, 160) || 'Untitled issue';
      automaticGroups.push({
        id: stableGroupId(`${bucketKey}:${anchor.source_type}:${anchor.source_id}`),
        botId: anchor.bot_id,
        botName: anchor.bot_name,
        issueType: anchor.issue_type,
        label,
        customLabel: false,
        issues: cluster,
      });
    }
  }

  return [...manualGroups.values(), ...automaticGroups].sort((left, right) => {
    const countOrder = right.issues.length - left.issues.length;
    if (countOrder !== 0) return countOrder;
    const typeOrder = left.issueType.localeCompare(right.issueType);
    return typeOrder === 0 ? left.label.localeCompare(right.label) : typeOrder;
  });
}

function iso(value: Date | string | null): string | null {
  if (value === null) return null;
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function toSuggestion(row: ImprovementSuggestionRow): ImprovementSuggestion {
  return {
    id: row.id,
    groupId: row.group_id,
    botId: row.bot_id,
    kind: row.kind,
    title: row.title,
    detail: row.detail,
    status: row.status,
    createdAt: iso(row.created_at) ?? '',
    reviewedAt: iso(row.reviewed_at),
    rejectReason: row.reject_reason,
    linkedAt: iso(row.linked_at),
    linkedResourceType: row.linked_resource_type,
    linkedResourceId: row.linked_resource_id,
    linkedResourceVersion: row.linked_resource_version,
  };
}

@Injectable()
export class ImprovementsService {
  constructor(
    private readonly repository: ImprovementsRepository,
    private readonly clock: Clock,
    @Inject(AUDIT_LOG) private readonly audit: AuditWriter,
  ) {}

  async groups(
    workspaceId: WorkspaceId,
    query: ImprovementGroupsQuery,
  ): Promise<ImprovementGroupsResponse> {
    if (query.botId !== undefined && !(await this.repository.botExists(workspaceId, query.botId))) {
      throw new AppError('not_found');
    }
    const from = new Date(`${query.from}T00:00:00.000Z`);
    const toExclusive = new Date(Date.parse(`${query.to}T00:00:00.000Z`) + 86_400_000);
    const issues = await this.repository.listIssues(workspaceId, from, toExclusive, query.botId);
    const assignments = await this.repository.listAssignments(workspaceId, issues);
    const groups = clusterImprovementIssues(issues, assignments);
    await this.repository.upsertAutomaticGroups(
      workspaceId,
      groups
        .filter((group) => !group.customLabel)
        .map((group) => ({
          id: group.id,
          bot_id: group.botId,
          issue_type: group.issueType,
          label: automaticLabel(group.issueType),
        })),
    );
    const ids = groups.map((group) => group.id);
    const [storedGroups, reviews, suggestions] = await Promise.all([
      this.repository.groupsByIds(workspaceId, ids),
      this.repository.reviewsByGroupIds(workspaceId, ids),
      this.repository.suggestionsByGroupIds(workspaceId, ids),
    ]);
    const storedById = new Map(storedGroups.map((group) => [group.id, group]));
    const reviewsById = new Map(reviews.map((review) => [review.group_id, review]));
    const suggestionsById = new Map<string, ImprovementSuggestionRow[]>();
    for (const suggestion of suggestions) {
      const bucket = suggestionsById.get(suggestion.group_id) ?? [];
      bucket.push(suggestion);
      suggestionsById.set(suggestion.group_id, bucket);
    }

    return {
      totalIssues: issues.length,
      groups: groups.map((group) => {
        const stored = storedById.get(group.id);
        const review = reviewsById.get(group.id);
        const daily = new Map<string, number>();
        for (const issue of group.issues) {
          const date = issue.created_at.toISOString().slice(0, 10);
          daily.set(date, (daily.get(date) ?? 0) + 1);
        }
        return {
          id: group.id,
          botId: group.botId,
          botName: group.botName,
          issueType: group.issueType,
          label: stored?.custom_label === true ? stored.label : group.label,
          customLabel: stored?.custom_label ?? group.customLabel,
          occurrenceCount: group.issues.length,
          daily: [...daily.entries()]
            .sort(([left], [right]) => left.localeCompare(right))
            .map(([day, count]) => ({ day, count })),
          examples: [...group.issues]
            .sort((left, right) => right.created_at.getTime() - left.created_at.getTime())
            .slice(0, 12)
            .map((issue) => ({
              sourceType: issue.source_type,
              sourceId: issue.source_id,
              conversationId: issue.conversation_id,
              text: issue.text,
              createdAt: issue.created_at.toISOString(),
              ...(issue.procedure_id === null ? {} : { procedureId: issue.procedure_id }),
              ...(issue.procedure_name === null ? {} : { procedureName: issue.procedure_name }),
              ...(issue.procedure_version === null
                ? {}
                : { procedureVersion: issue.procedure_version }),
            })),
          reviewedAt: iso(review?.reviewed_at ?? null),
          reviewNote: review?.note ?? null,
          suggestions: (suggestionsById.get(group.id) ?? []).map((suggestion) => ({
            suggestionId: suggestion.id,
            kind: suggestion.kind,
            title: suggestion.title,
            status: suggestion.status,
            linkedAt: iso(suggestion.linked_at),
            resourceType: suggestion.linked_resource_type,
            resourceId: suggestion.linked_resource_id,
            resourceVersion: suggestion.linked_resource_version,
          })),
        };
      }),
    };
  }

  async renameGroup(
    workspaceId: WorkspaceId,
    groupId: string,
    label: string,
    actorUserId: UserId,
  ): Promise<{ id: string; label: string }> {
    return this.repository.transaction(async (manager) => {
      const group = await this.repository.group(workspaceId, groupId, manager);
      if (group === null) throw new AppError('not_found');
      if (
        !(await this.repository.updateGroupLabel(workspaceId, groupId, label, actorUserId, manager))
      ) {
        throw new AppError('not_found');
      }
      await this.audit.record(
        {
          workspaceId,
          actorUserId,
          action: 'support.improvement_group_renamed',
          targetType: 'support_improvement_group',
          targetId: groupId,
          metadata: { issueType: group.issue_type },
        },
        manager,
      );
      return { id: groupId, label };
    });
  }

  async moveIssue(
    workspaceId: WorkspaceId,
    sourceGroupId: string,
    input: ImprovementGroupMove,
    actorUserId: UserId,
  ): Promise<{ groupId: string }> {
    const sourceGroup = await this.repository.group(workspaceId, sourceGroupId);
    if (sourceGroup === null) throw new AppError('not_found');
    const identity = await this.repository.sourceIdentity(
      workspaceId,
      sourceGroup.issue_type,
      input.sourceType,
      input.sourceId,
    );
    if (identity?.bot_id !== sourceGroup.bot_id) throw new AppError('not_found');

    return this.repository.transaction(async (manager) => {
      let targetGroupId: string;
      if (input.targetGroupId !== undefined) {
        const target = await this.repository.group(workspaceId, input.targetGroupId, manager);
        if (target?.bot_id !== sourceGroup.bot_id || target.issue_type !== sourceGroup.issue_type) {
          throw new AppError('not_found');
        }
        targetGroupId = target.id;
      } else {
        if (input.newGroupLabel === undefined) throw new AppError('validation_failed');
        targetGroupId = await this.repository.createManualGroup({
          workspaceId,
          botId: sourceGroup.bot_id,
          issueType: sourceGroup.issue_type,
          label: input.newGroupLabel,
          actorUserId,
          manager,
        });
      }
      await this.repository.saveAssignment({
        workspaceId,
        sourceType: input.sourceType,
        sourceId: input.sourceId,
        groupId: targetGroupId,
        actorUserId,
        manager,
      });
      await this.audit.record(
        {
          workspaceId,
          actorUserId,
          action: 'support.improvement_group_corrected',
          targetType: 'support_improvement_group',
          targetId: sourceGroupId,
          metadata: { sourceType: input.sourceType, targetGroupId },
        },
        manager,
      );
      return { groupId: targetGroupId };
    });
  }

  async reviewGroup(
    workspaceId: WorkspaceId,
    groupId: string,
    input: ImprovementGroupReview,
    actorUserId: UserId,
  ): Promise<{ reviewedAt: string }> {
    return this.repository.transaction(async (manager) => {
      const group = await this.repository.group(workspaceId, groupId, manager);
      if (group === null) throw new AppError('not_found');
      const now = this.clock.now();
      await this.repository.saveGroupReview({
        workspaceId,
        groupId,
        note: input.note,
        actorUserId,
        manager,
      });
      await this.audit.record(
        {
          workspaceId,
          actorUserId,
          action: 'support.improvement_group_reviewed',
          targetType: 'support_improvement_group',
          targetId: groupId,
          metadata: { issueType: group.issue_type },
        },
        manager,
      );
      return { reviewedAt: now.toISOString() };
    });
  }

  async createSuggestion(
    workspaceId: WorkspaceId,
    groupId: string,
    input: CreateImprovementSuggestionRequest,
    actorUserId: UserId,
  ): Promise<ImprovementSuggestion> {
    return this.repository.transaction(async (manager) => {
      const group = await this.repository.group(workspaceId, groupId, manager);
      if (group === null) throw new AppError('not_found');
      if (!(await this.repository.hasGroupReview(workspaceId, groupId, manager))) {
        throw new AppError('conflict', {
          message: 'Review the issue group before drafting a change.',
        });
      }
      const defaultTitle =
        input.kind === 'knowledge_edit'
          ? 'Review knowledge coverage for recurring unanswered questions'
          : input.kind === 'procedure_edit'
            ? 'Review the affected procedure version and its failed outcomes'
            : 'Add a regression case for the reviewed support failure';
      const defaultDetail =
        input.kind === 'knowledge_edit'
          ? 'Inspect the linked examples and draft a knowledge update through the knowledge review queue.'
          : input.kind === 'procedure_edit'
            ? 'Inspect the linked examples and draft a procedure update in the procedure builder. Keep the published version unchanged until simulation passes.'
            : 'Use the linked example to author a synthetic regression case in an evaluation dataset.';
      const row = await this.repository.createSuggestion({
        workspaceId,
        groupId,
        botId: group.bot_id,
        kind: input.kind,
        title: input.title ?? defaultTitle.slice(0, 160),
        detail: input.detail ?? defaultDetail,
        actorUserId,
        manager,
      });
      await this.audit.record(
        {
          workspaceId,
          actorUserId,
          action: 'support.improvement_suggestion_drafted',
          targetType: 'support_improvement_suggestion',
          targetId: row.id,
          metadata: { groupId, kind: row.kind },
        },
        manager,
      );
      return toSuggestion(row);
    });
  }

  async decideSuggestion(
    workspaceId: WorkspaceId,
    suggestionId: string,
    input: ImprovementSuggestionDecision,
    actorUserId: UserId,
  ): Promise<ImprovementSuggestion> {
    return this.repository.transaction(async (manager) => {
      const row = await this.repository.suggestionForUpdate(workspaceId, suggestionId, manager);
      if (row === null) throw new AppError('not_found');
      if (row.status !== 'draft') throw new AppError('conflict');
      const status = input.decision === 'approve' ? 'approved' : 'rejected';
      const reason = input.decision === 'reject' ? (input.reason ?? '') : null;
      await this.repository.setSuggestionDecision({
        workspaceId,
        suggestionId,
        status,
        actorUserId,
        reason,
        manager,
      });
      await this.audit.record(
        {
          workspaceId,
          actorUserId,
          action: 'support.improvement_suggestion_reviewed',
          targetType: 'support_improvement_suggestion',
          targetId: suggestionId,
          metadata: { status, kind: row.kind },
        },
        manager,
      );
      return toSuggestion({ ...row, status, reviewed_at: this.clock.now(), reject_reason: reason });
    });
  }

  async linkSuggestion(
    workspaceId: WorkspaceId,
    suggestionId: string,
    input: ImprovementSuggestionLink,
    actorUserId: UserId,
  ): Promise<ImprovementSuggestion> {
    return this.repository.transaction(async (manager) => {
      const row = await this.repository.suggestionForUpdate(workspaceId, suggestionId, manager);
      if (row === null) throw new AppError('not_found');
      if (row.status !== 'approved') throw new AppError('conflict');
      const expectedResource =
        row.kind === 'knowledge_edit'
          ? 'knowledge_source'
          : row.kind === 'procedure_edit'
            ? 'procedure_version'
            : 'eval_case';
      if (input.resourceType !== expectedResource) throw new AppError('validation_failed');
      const present = await this.repository.resourceExists({
        workspaceId,
        botId: row.bot_id,
        kind: row.kind,
        resourceType: input.resourceType,
        resourceId: input.resourceId,
        resourceVersion: input.resourceVersion,
        manager,
      });
      if (!present) throw new AppError('not_found');
      await this.repository.linkSuggestion({
        workspaceId,
        suggestionId,
        resourceType: input.resourceType,
        resourceId: input.resourceId,
        resourceVersion: input.resourceVersion,
        manager,
      });
      await this.audit.record(
        {
          workspaceId,
          actorUserId,
          action: 'support.improvement_change_linked',
          targetType: 'support_improvement_suggestion',
          targetId: suggestionId,
          metadata: {
            resourceType: input.resourceType,
            resourceId: input.resourceId,
            resourceVersion: input.resourceVersion ?? null,
          },
        },
        manager,
      );
      return toSuggestion({
        ...row,
        status: 'linked',
        linked_at: this.clock.now(),
        linked_resource_type: input.resourceType,
        linked_resource_id: input.resourceId,
        linked_resource_version: input.resourceVersion ?? null,
      });
    });
  }
}
