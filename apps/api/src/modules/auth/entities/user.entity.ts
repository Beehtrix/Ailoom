// SPDX-License-Identifier: AGPL-3.0-only
import {
  Check,
  Column,
  CreateDateColumn,
  Entity,
  PrimaryColumn,
  Unique,
  UpdateDateColumn,
} from 'typeorm';

@Entity({ name: 'users' })
@Unique('users_email_key', ['email'])
@Check(
  'users_totp_secret_complete',
  '("totp_secret_ciphertext" IS NULL AND "totp_secret_iv" IS NULL AND "totp_secret_tag" IS NULL AND "totp_key_version" IS NULL) OR ("totp_secret_ciphertext" IS NOT NULL AND "totp_secret_iv" IS NOT NULL AND "totp_secret_tag" IS NOT NULL AND "totp_key_version" IS NOT NULL)',
)
export class UserEntity {
  @PrimaryColumn({ type: 'uuid', default: () => 'uuidv7()' })
  id!: string;

  @Column({ type: 'citext' })
  email!: string;

  @Column({ type: 'text' })
  passwordHash!: string;

  @Column({ type: 'text', nullable: true })
  name!: string | null;

  @Column({ type: 'timestamptz', nullable: true })
  emailVerifiedAt!: Date | null;

  @Column({ type: 'boolean', default: false })
  isInstanceAdmin!: boolean;

  @Column({ type: 'int', default: 0 })
  tokenVersion!: number;

  @Column({ type: 'bytea', nullable: true })
  totpSecretCiphertext!: Buffer | null;

  @Column({ type: 'bytea', nullable: true })
  totpSecretIv!: Buffer | null;

  @Column({ type: 'bytea', nullable: true })
  totpSecretTag!: Buffer | null;

  @Column({ type: 'int', nullable: true })
  totpKeyVersion!: number | null;

  @Column({ type: 'timestamptz', nullable: true })
  totpPendingAt!: Date | null;

  @Column({ type: 'timestamptz', nullable: true })
  totpEnabledAt!: Date | null;

  @Column({ type: 'bigint', nullable: true })
  totpLastStep!: string | null;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt!: Date;
}
