// SPDX-License-Identifier: AGPL-3.0-only
import type { IncomingMessage } from 'node:http';

import {
  type CanActivate,
  type ExecutionContext,
  Inject,
  Injectable,
  SetMetadata,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';

import { APP_CONFIG, type AppConfig } from '../config';
import { AppError } from '../errors';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const CSRF_EXEMPT = 'security:csrf-exempt';

/** Exempt only a machine-to-machine callback that authenticates its own request. */
export const CsrfExempt = (): MethodDecorator & ClassDecorator => SetMetadata(CSRF_EXEMPT, true);

type CsrfRequest = IncomingMessage;

function originOf(value: string): string | null {
  try {
    return new URL(value).origin;
  } catch {
    return null;
  }
}

/**
 * Spec §10.1: a mutating `/api/v1` request must come from the admin app, proven by
 * `X-Requested-With: fetch` and an `Origin` matching `PUBLIC_URL`. SameSite cookies alone do
 * not cover older browsers or non-browser clients.
 */
@Injectable()
export class CsrfGuard implements CanActivate {
  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly reflector: Reflector,
  ) {}

  canActivate(context: ExecutionContext): boolean {
    if (
      this.reflector.getAllAndOverride<boolean>(CSRF_EXEMPT, [
        context.getHandler(),
        context.getClass(),
      ])
    ) {
      return true;
    }
    const request = context.switchToHttp().getRequest<CsrfRequest>();
    if (SAFE_METHODS.has(request.method ?? 'GET')) return true;
    if (!(request.url ?? '').startsWith('/api/v1/')) return true;

    // API-key requests are machine-to-machine and do not carry browser cookies, so CSRF does
    // not apply. The access guard still authenticates and scopes the key afterward.
    if (/^Bearer\s+ak_live_/i.test(request.headers.authorization ?? '')) return true;

    if (request.headers['x-requested-with'] !== 'fetch') throw new AppError('csrf_failed');
    const origin = request.headers.origin;
    if (typeof origin !== 'string' || originOf(origin) !== this.config.publicUrl.origin) {
      throw new AppError('csrf_failed');
    }
    return true;
  }
}
