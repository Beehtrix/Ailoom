// SPDX-License-Identifier: AGPL-3.0-only
import { Injectable } from '@nestjs/common';
import { z } from 'zod';

import { identityPublicJwkSchema, type IdentityPublicJwk } from '@app/shared';

import { Clock } from '../../common/clock';
import { AppError } from '../../common/errors';
import type { BotEntity } from '../bots';
import { IdentityAssertionsRepository } from './identity-assertions.repository';

const claimsSchema = z.object({
  sub: z.string().trim().min(1).max(255),
  iss: z.url(),
  aud: z.union([z.string(), z.array(z.string())]),
  exp: z.number().int(),
  iat: z.number().int(),
  jti: z.uuid(),
  email: z.email().max(254).optional(),
  name: z.string().trim().min(1).max(100).optional(),
});

export interface VerifiedVisitorIdentity {
  externalId: string;
  expiresAt: Date;
  verificationMethod: 'host_assertion';
  email?: string;
  name?: string;
}

/** Verifies one-use host assertions; this service never accepts identity data from the browser. */
@Injectable()
export class IdentityAssertionService {
  private joseModule: Promise<typeof import('jose')> | undefined;

  constructor(
    private readonly clock: Clock,
    private readonly assertions: IdentityAssertionsRepository,
  ) {}

  async verify(bot: BotEntity, assertion: string): Promise<VerifiedVisitorIdentity> {
    if (bot.identityIssuer === null || bot.identityPublicJwk === null) {
      throw new AppError('unauthorized');
    }
    const jwk = identityPublicJwkSchema.safeParse(bot.identityPublicJwk);
    if (!jwk.success) throw new AppError('unauthorized');

    try {
      const jose = await this.jose();
      const keyJwk: IdentityPublicJwk = {
        kty: jwk.data.kty,
        crv: jwk.data.crv,
        x: jwk.data.x,
        ...(jwk.data.kid === undefined ? {} : { kid: jwk.data.kid }),
      };
      const key = await jose.importJWK(keyJwk as import('jose').JWK, 'EdDSA');
      const { payload, protectedHeader } = await jose.jwtVerify(assertion, key, {
        algorithms: ['EdDSA'],
        issuer: bot.identityIssuer,
        audience: bot.publicKey,
        currentDate: this.clock.now(),
        maxTokenAge: '2 minutes',
        requiredClaims: ['sub', 'iss', 'aud', 'iat', 'exp', 'jti'],
      });
      if (jwk.data.kid !== undefined && protectedHeader.kid !== jwk.data.kid) {
        throw new AppError('unauthorized');
      }
      const claims = claimsSchema.parse(payload);
      const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
      if (!audiences.includes(bot.publicKey) || !audiences.includes(bot.workspaceId)) {
        throw new AppError('unauthorized');
      }
      if (claims.exp <= claims.iat || claims.exp - claims.iat > 120) {
        throw new AppError('unauthorized');
      }
      const consumed = await this.assertions.consume(
        bot.workspaceId,
        bot.id,
        claims.jti,
        new Date(claims.exp * 1000),
        this.clock.now(),
      );
      if (!consumed) throw new AppError('unauthorized');
      return {
        externalId: claims.sub,
        expiresAt: new Date(claims.exp * 1000),
        verificationMethod: 'host_assertion',
        ...(claims.email === undefined ? {} : { email: claims.email }),
        ...(claims.name === undefined ? {} : { name: claims.name }),
      };
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw new AppError('unauthorized', { cause: error });
    }
  }

  private jose(): Promise<typeof import('jose')> {
    this.joseModule ??= import('jose');
    return this.joseModule;
  }
}
