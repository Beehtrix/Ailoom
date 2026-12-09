// SPDX-License-Identifier: AGPL-3.0-only
import {
  Column,
  Check,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryColumn,
} from 'typeorm';

import {
  CHANNELS,
  CONVERSATION_STATUSES,
  HANDOFF_REASONS,
  PRIORITIES,
  type Channel,
  type ConversationStatus,
  type HandoffReason,
  type Priority,
} from '@app/shared';

import type { WorkspaceId } from '../../../db/ids';
import { TenantEntity } from '../../../db/tenant-entity';
import { UserEntity } from '../../auth';
import { BotEntity } from '../../bots';
import { WorkspaceEntity } from '../../workspaces';
import { ContactEntity } from './contact.entity';

/**
 * A conversation between a contact and a bot or agent (spec §9.4). Inbox indexes are
 * hand-written in migrations, hence `synchronize: false`.
 */
@Entity({ name: 'conversations' })
@Index('conversations_id_workspace_id_key', ['id', 'workspaceId'], { unique: true })
@Index('conversations_inbox', { synchronize: false })
@Index('conversations_inbox_priority', { synchronize: false })
@Index('conversations_inbox_priority_status', { synchronize: false })
@Index('conversations_sla_due_idx', { synchronize: false })
@Index('conversations_outcomes_range', { synchronize: false })
@Index('conversations_tags_idx', { synchronize: false })
@Index('conversations_contact_id', ['contactId'])
@Index('conversations_bot_id', ['botId'])
@Check('conversations_csat_score_check', '"csat_score" IS NULL OR "csat_score" BETWEEN 1 AND 5')
@Check(
  'conversations_csat_comment_length_check',
  '"csat_comment" IS NULL OR char_length("csat_comment") <= 1000',
)
@Check('conversations_tags_limit_check', 'cardinality("tags") <= 20')
export class ConversationEntity extends TenantEntity {
  @PrimaryColumn({ type: 'uuid', default: () => 'uuidv7()' })
  override id!: string;

  @Column({ type: 'uuid' })
  override workspaceId!: WorkspaceId;

  @ManyToOne(() => WorkspaceEntity, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'workspace_id',
    foreignKeyConstraintName: 'conversations_workspace_id_fkey',
  })
  workspace!: WorkspaceEntity;

  @Column({ type: 'uuid' })
  botId!: string;

  @ManyToOne(() => BotEntity, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'bot_id', foreignKeyConstraintName: 'conversations_bot_id_fkey' })
  bot!: BotEntity;

  @Column({ type: 'uuid' })
  contactId!: string;

  @ManyToOne(() => ContactEntity, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'contact_id', foreignKeyConstraintName: 'conversations_contact_id_fkey' })
  contact!: ContactEntity;

  @Column({ type: 'enum', enum: CHANNELS, enumName: 'channel', default: 'web' })
  channel!: Channel;

  @Column({
    type: 'enum',
    enum: CONVERSATION_STATUSES,
    enumName: 'conversation_status',
    default: 'ai',
  })
  status!: ConversationStatus;

  @Column({ type: 'uuid', nullable: true })
  assignedUserId!: string | null;

  /** Optimistic token for assignment, priority, and status mutations. */
  @Column({ type: 'int', default: 1 })
  workflowVersion!: number;

  /** Makes a retried client workflow mutation idempotent. */
  @Column({ type: 'uuid', nullable: true })
  lastWorkflowMutationId!: string | null;

  @ManyToOne(() => UserEntity, { onDelete: 'SET NULL' })
  @JoinColumn({
    name: 'assigned_user_id',
    foreignKeyConstraintName: 'conversations_assigned_user_id_fkey',
  })
  assignedUser!: UserEntity | null;

  @Column({ type: 'enum', enum: HANDOFF_REASONS, enumName: 'handoff_reason', nullable: true })
  handoffReason!: HandoffReason | null;

  @Column({ type: 'timestamptz', nullable: true })
  handoffRequestedAt!: Date | null;

  @Column({ type: 'timestamptz', nullable: true })
  firstResponseDueAt!: Date | null;

  @Column({ type: 'timestamptz', nullable: true })
  resolutionDueAt!: Date | null;

  @Column({ type: 'timestamptz', nullable: true })
  firstResponseBreachedAt!: Date | null;

  @Column({ type: 'timestamptz', nullable: true })
  resolutionBreachedAt!: Date | null;

  @Column({ type: 'enum', enum: PRIORITIES, enumName: 'priority', default: 'normal' })
  priority!: Priority;

  @Column({ type: 'text', array: true, default: () => "'{}'" })
  tags!: string[];

  /** Keyed digest of the visitor IP for workspace blocking; the raw address is never stored. */
  @Column({ type: 'text', nullable: true })
  visitorIpHash!: string | null;

  /** Inbox sort key. */
  @Column({ type: 'timestamptz', default: () => 'now()' })
  lastMessageAt!: Date;

  @Column({ type: 'timestamptz', nullable: true })
  closedAt!: Date | null;

  @Column({ type: 'smallint', nullable: true })
  csatScore!: number | null;

  @Column({ type: 'text', nullable: true })
  csatComment!: string | null;

  @Column({ type: 'timestamptz', nullable: true })
  csatAt!: Date | null;

  /** Facts maintained by database triggers for low-latency outcome reporting. */
  @Column({ type: 'boolean', default: false })
  outcomeHasVisitorMessage!: boolean;

  @Column({ type: 'boolean', default: false })
  outcomeHasCompleteAiAnswer!: boolean;

  @Column({ type: 'boolean', default: false })
  outcomeHasAiDownvote!: boolean;

  @Column({ type: 'timestamptz', nullable: true })
  outcomeFirstAgentReplyAt!: Date | null;

  @Column({ type: 'numeric', precision: 18, scale: 6, default: '0' })
  outcomeTraceCostUsd!: string;

  /** Page URL, user agent, locale at start. */
  @Column({ type: 'jsonb', default: () => "'{}'" })
  metadata!: Record<string, unknown>;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt!: Date;
}
