// SPDX-License-Identifier: AGPL-3.0-only
import { createHmac, randomInt } from 'node:crypto';

import { Inject, Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { z } from 'zod';

import { Clock } from '../../common/clock';
import { APP_CONFIG, type AppConfig } from '../../common/config';
import { AppError } from '../../common/errors';
import { EmailService } from '../email';
import { VisitorIdentityCodesRepository } from './visitor-identity-codes.repository';
import type { CurrentVisitorData } from './widget-rate-limits';

const identityEmailSchema = z.string().trim().max(254).pipe(z.email());
const CODE_TTL_MS = 10 * 60 * 1000;

export interface EmailCodeIdentity {
  externalId: string;
  email: string;
  expiresAt: null;
  verificationMethod: 'email_otp';
}

/** Issues and verifies session-bound, one-time email codes without storing the address or code. */
@Injectable()
export class EmailIdentityService {
  constructor(
    private readonly ds: DataSource,
    private readonly codes: VisitorIdentityCodesRepository,
    private readonly email: EmailService,
    private readonly clock: Clock,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async request(visitor: CurrentVisitorData, rawEmail: unknown): Promise<void> {
    const parsed = identityEmailSchema.safeParse(rawEmail);
    if (!parsed.success) throw new AppError('validation_failed');
    const address = parsed.data.toLowerCase();
    const code = randomInt(0, 1_000_000).toString().padStart(6, '0');
    const now = this.clock.now();
    await this.ds.transaction(async (manager) => {
      const allowed = await this.codes.issue(manager, {
        workspaceId: visitor.claims.workspaceId,
        botId: visitor.bot.id,
        contactId: visitor.claims.contactId,
        emailHash: this.digest('email', address),
        codeHash: this.digest('code', code),
        expiresAt: new Date(now.getTime() + CODE_TTL_MS),
        now,
      });
      if (!allowed) return;
      await this.email.send('visitor_identity_code', address, { code }, { manager });
    });
    // Suppression after the per-session limit is intentionally indistinguishable from delivery.
  }

  async verify(
    visitor: CurrentVisitorData,
    rawEmail: unknown,
    rawCode: unknown,
  ): Promise<EmailCodeIdentity> {
    const emailParsed = identityEmailSchema.safeParse(rawEmail);
    const codeParsed = z
      .string()
      .regex(/^\d{6}$/)
      .safeParse(rawCode);
    if (!emailParsed.success || !codeParsed.success) throw new AppError('unauthorized');
    const email = emailParsed.data.toLowerCase();
    const emailHash = this.digest('email', email);
    const valid = await this.codes.consume(
      visitor.claims.workspaceId,
      visitor.bot.id,
      visitor.claims.contactId,
      emailHash,
      this.digest('code', codeParsed.data),
      this.clock.now(),
    );
    if (!valid) throw new AppError('unauthorized');
    return {
      externalId: `email:${visitor.claims.contactId}`,
      email,
      expiresAt: null,
      verificationMethod: 'email_otp',
    };
  }

  private digest(kind: 'email' | 'code', value: string): Buffer {
    return createHmac('sha256', this.config.widgetSecret)
      .update(`ailoom:visitor-identity:${kind}:v1:${value}`)
      .digest();
  }
}
