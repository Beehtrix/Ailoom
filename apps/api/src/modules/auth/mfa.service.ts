// SPDX-License-Identifier: AGPL-3.0-only
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

import { Injectable } from '@nestjs/common';
import { DataSource, type EntityManager } from 'typeorm';

import { SecretBox, sha256Hex } from '../../common/crypto';
import { AppError } from '../../common/errors';
import type { UserId } from '../../db/ids';
import { PasswordHasher } from './password-hasher';
import { SessionsService } from './sessions.service';
import { UsersRepository } from './users.repository';

const TOTP_PERIOD_SECONDS = 30;
const TOTP_DIGITS = 6;
const TOTP_PENDING_TTL_MS = 10 * 60_000;
const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

interface FactorRow {
  totp_secret_ciphertext: Buffer | null;
  totp_secret_iv: Buffer | null;
  totp_secret_tag: Buffer | null;
  totp_key_version: number | null;
  totp_pending_at: Date | null;
  totp_enabled_at: Date | null;
}

export function encodeBase32(input: Buffer): string {
  let bits = 0;
  let value = 0;
  let output = '';
  for (const byte of input) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      output += BASE32_ALPHABET.charAt((value >>> bits) & 31);
      value &= (1 << bits) - 1;
    }
  }
  if (bits > 0) output += BASE32_ALPHABET.charAt((value << (5 - bits)) & 31);
  return output;
}

function decodeBase32(input: string): Buffer {
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const char of input.toUpperCase().replace(/=+$/g, '')) {
    const index = BASE32_ALPHABET.indexOf(char);
    if (index < 0) throw new Error('invalid base32 secret');
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 255);
      bits -= 8;
      value &= (1 << bits) - 1;
    }
  }
  return Buffer.from(bytes);
}

/** TypeORM's Postgres driver returns `[rows, rowCount]` for UPDATE/DELETE statements. */
function rowsFromWrite(result: unknown): unknown[] {
  if (!Array.isArray(result)) return [];
  return Array.isArray(result[0]) ? result[0] : result;
}

export function totpCode(secret: string, at = new Date()): string {
  const counter = Math.floor(at.getTime() / 1000 / TOTP_PERIOD_SECONDS);
  const message = Buffer.alloc(8);
  message.writeBigUInt64BE(BigInt(counter));
  const digest = createHmac('sha1', decodeBase32(secret)).update(message).digest();
  const offset = (digest[digest.length - 1] ?? 0) & 0x0f;
  const truncated =
    (((digest[offset] ?? 0) & 0x7f) << 24) |
    ((digest[offset + 1] ?? 0) << 16) |
    ((digest[offset + 2] ?? 0) << 8) |
    (digest[offset + 3] ?? 0);
  return String(truncated % 10 ** TOTP_DIGITS).padStart(TOTP_DIGITS, '0');
}

export function matchingTotpStep(secret: string, code: string, at = new Date()): number | null {
  if (!/^\d{6}$/.test(code)) return null;
  const received = Buffer.from(code);
  for (const window of [-1, 0, 1]) {
    const step = Math.floor(at.getTime() / 1000 / TOTP_PERIOD_SECONDS) + window;
    if (step < 0) continue;
    const candidate = Buffer.from(totpCode(secret, new Date(step * TOTP_PERIOD_SECONDS * 1000)));
    if (timingSafeEqual(received, candidate)) return step;
  }
  return null;
}

export function verifyTotp(secret: string, code: string, at = new Date()): boolean {
  return matchingTotpStep(secret, code, at) !== null;
}

@Injectable()
export class MfaService {
  constructor(
    private readonly ds: DataSource,
    private readonly secrets: SecretBox,
    private readonly hasher: PasswordHasher,
    private readonly users: UsersRepository,
    private readonly sessions: SessionsService,
  ) {}

  async status(userId: UserId): Promise<{ enabled: boolean }> {
    const factor = await this.factor(userId);
    return { enabled: factor?.totp_enabled_at !== null && factor?.totp_enabled_at !== undefined };
  }

  async startEnrollment(
    userId: UserId,
    currentPassword: string,
  ): Promise<{
    secret: string;
    otpauthUri: string;
    expiresAt: string;
  }> {
    const user = await this.users.findById(userId);
    if (user === null || !(await this.hasher.verify(user.passwordHash, currentPassword))) {
      throw new AppError('invalid_credentials');
    }
    const current = await this.factor(userId);
    if (current?.totp_enabled_at !== null && current?.totp_enabled_at !== undefined) {
      throw new AppError('conflict');
    }
    const secret = encodeBase32(randomBytes(20));
    const sealed = this.secrets.seal(secret);
    const startedAt = new Date();
    const expiresAt = new Date(startedAt.getTime() + TOTP_PENDING_TTL_MS);
    await this.ds.query(
      `UPDATE users
          SET totp_secret_ciphertext = $2, totp_secret_iv = $3, totp_secret_tag = $4,
              totp_key_version = $5, totp_pending_at = $6
        WHERE id = $1`,
      [userId, sealed.ciphertext, sealed.iv, sealed.tag, sealed.keyVersion, startedAt],
    );
    const label = encodeURIComponent(`AiLoom:${user.email}`);
    const issuer = encodeURIComponent('AiLoom');
    return {
      secret,
      otpauthUri: `otpauth://totp/${label}?secret=${secret}&issuer=${issuer}&algorithm=SHA1&digits=6&period=30`,
      expiresAt: expiresAt.toISOString(),
    };
  }

  async confirmEnrollment(userId: UserId, code: string): Promise<{ recoveryCodes: string[] }> {
    const factor = await this.factor(userId);
    const secret = this.openSecret(factor);
    if (
      secret === null ||
      factor?.totp_pending_at === null ||
      factor?.totp_pending_at === undefined ||
      factor.totp_pending_at.getTime() + TOTP_PENDING_TTL_MS <= Date.now()
    ) {
      throw new AppError('invalid_token');
    }
    const step = matchingTotpStep(secret, code);
    if (step === null) throw new AppError('invalid_credentials');

    const recoveryCodes = Array.from({ length: 10 }, makeRecoveryCode);
    await this.ds.transaction(async (manager) => {
      const enabled = await manager.query<unknown>(
        `UPDATE users SET totp_enabled_at = now(), totp_pending_at = NULL,
                          totp_last_step = $2
          WHERE id = $1 AND totp_enabled_at IS NULL AND totp_pending_at = $3
          RETURNING id`,
        [userId, step, factor.totp_pending_at],
      );
      if (rowsFromWrite(enabled).length === 0) throw new AppError('conflict');
      await manager.query('DELETE FROM auth_mfa_recovery_codes WHERE user_id = $1', [userId]);
      for (const recoveryCode of recoveryCodes) {
        await manager.query(
          'INSERT INTO auth_mfa_recovery_codes (user_id, code_hash) VALUES ($1, $2)',
          [userId, hashRecoveryCode(recoveryCode)],
        );
      }
      await this.recordAudit(userId, 'auth.mfa_enabled', manager);
    });
    return { recoveryCodes };
  }

  async disable(
    userId: UserId,
    input: {
      currentPassword: string;
      code?: string | undefined;
      recoveryCode?: string | undefined;
    },
  ): Promise<void> {
    const user = await this.users.findById(userId);
    if (user === null || !(await this.hasher.verify(user.passwordHash, input.currentPassword))) {
      throw new AppError('invalid_credentials');
    }
    const factor = await this.factor(userId);
    if (factor?.totp_enabled_at === null || factor?.totp_enabled_at === undefined) {
      throw new AppError('conflict');
    }
    const secret = this.openSecret(factor);
    const step =
      secret !== null && input.code !== undefined ? matchingTotpStep(secret, input.code) : null;
    await this.ds.transaction(async (manager) => {
      const validTotp = step !== null && (await this.consumeTotpStep(userId, step, manager));
      const validRecovery =
        input.recoveryCode !== undefined &&
        (await this.consumeRecoveryCode(userId, input.recoveryCode, manager));
      if (!validTotp && !validRecovery) throw new AppError('invalid_credentials');
      await manager.query(
        `UPDATE users
            SET totp_secret_ciphertext = NULL, totp_secret_iv = NULL, totp_secret_tag = NULL,
                totp_key_version = NULL, totp_pending_at = NULL, totp_enabled_at = NULL,
                totp_last_step = NULL
          WHERE id = $1`,
        [userId],
      );
      await manager.query('DELETE FROM auth_mfa_recovery_codes WHERE user_id = $1', [userId]);
      await this.sessions.revokeAllForUser(userId, 'logout_all', manager);
      await this.recordAudit(userId, 'auth.mfa_disabled', manager);
    });
  }

  async verifyLogin(
    userId: UserId,
    input: { code?: string | undefined; recoveryCode?: string | undefined },
  ): Promise<boolean> {
    const factor = await this.factor(userId);
    if (factor?.totp_enabled_at === null || factor?.totp_enabled_at === undefined) return true;
    if (input.code !== undefined) {
      const secret = this.openSecret(factor);
      if (secret === null) return false;
      const step = matchingTotpStep(secret, input.code);
      return step !== null && this.consumeTotpStep(userId, step);
    }
    if (input.recoveryCode !== undefined)
      return this.consumeRecoveryCode(userId, input.recoveryCode);
    return false;
  }

  private async factor(userId: UserId): Promise<FactorRow | null> {
    const rows = await this.ds.query<FactorRow[]>(
      `SELECT totp_secret_ciphertext, totp_secret_iv, totp_secret_tag, totp_key_version,
              totp_pending_at, totp_enabled_at
         FROM users WHERE id = $1`,
      [userId],
    );
    return rows[0] ?? null;
  }

  private openSecret(factor: FactorRow | null): string | null {
    if (
      factor?.totp_secret_ciphertext === null ||
      factor?.totp_secret_iv === null ||
      factor?.totp_secret_tag === null ||
      factor?.totp_key_version === null ||
      factor === null
    ) {
      return null;
    }
    return this.secrets.open({
      ciphertext: factor.totp_secret_ciphertext,
      iv: factor.totp_secret_iv,
      tag: factor.totp_secret_tag,
      keyVersion: factor.totp_key_version,
    });
  }

  private async consumeRecoveryCode(
    userId: UserId,
    code: string,
    manager?: EntityManager,
  ): Promise<boolean> {
    const query = manager === undefined ? this.ds.query.bind(this.ds) : manager.query.bind(manager);
    const result = await query<unknown>(
      `DELETE FROM auth_mfa_recovery_codes
        WHERE user_id = $1 AND code_hash = $2
        RETURNING user_id`,
      [userId, hashRecoveryCode(code)],
    );
    return rowsFromWrite(result).length > 0;
  }

  private async consumeTotpStep(
    userId: UserId,
    step: number,
    manager?: EntityManager,
  ): Promise<boolean> {
    const query = manager === undefined ? this.ds.query.bind(this.ds) : manager.query.bind(manager);
    const rows = await query<unknown>(
      `UPDATE users SET totp_last_step = $2
        WHERE id = $1 AND totp_enabled_at IS NOT NULL
          AND (totp_last_step IS NULL OR totp_last_step < $2)
        RETURNING id`,
      [userId, step],
    );
    return rowsFromWrite(rows).length > 0;
  }

  private async recordAudit(
    userId: UserId,
    action: 'auth.mfa_enabled' | 'auth.mfa_disabled',
    manager: EntityManager,
  ): Promise<void> {
    await manager.query(
      `INSERT INTO audit_log (workspace_id, actor_user_id, action, target_type, target_id, metadata)
       VALUES (NULL, $1, $2, 'user', $1, '{}'::jsonb)`,
      [userId, action],
    );
  }
}

function makeRecoveryCode(): string {
  const raw = randomBytes(15).toString('hex').toUpperCase();
  return raw.match(/.{1,5}/g)?.join('-') ?? raw;
}

function hashRecoveryCode(code: string): string {
  return sha256Hex(code.replace(/-/g, '').toUpperCase());
}
