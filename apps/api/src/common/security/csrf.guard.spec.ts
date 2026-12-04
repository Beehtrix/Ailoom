// SPDX-License-Identifier: AGPL-3.0-only
import type { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { describe, expect, it } from 'vitest';

import type { AppConfig } from '../config';
import { CsrfExempt, CsrfGuard } from './csrf.guard';

class ZendeskCallbackController {
  receive(): string {
    return 'callback';
  }
}
CsrfExempt()(ZendeskCallbackController);

class AdminController {
  receive(): string {
    return 'admin';
  }
}

function context(
  controller: { prototype: { receive: () => void } },
  request: { method: string; url: string; headers: Record<string, string> },
): ExecutionContext {
  return {
    getHandler: () => controller.prototype.receive,
    getClass: () => controller,
    switchToHttp: () => ({ getRequest: () => request }),
  } as unknown as ExecutionContext;
}

const config = { publicUrl: new URL('https://support.example.com') } as AppConfig;

describe('CsrfGuard', () => {
  it('allows an explicitly exempt machine callback to authenticate its own request', () => {
    const guard = new CsrfGuard(config, new Reflector());
    const request = {
      method: 'POST',
      url: '/api/v1/workspaces/w1/integrations/i1/zendesk/case-status',
      headers: {},
    };

    expect(guard.canActivate(context(ZendeskCallbackController, request))).toBe(true);
  });

  it('continues to require same-origin proof for ordinary admin API mutations', () => {
    const guard = new CsrfGuard(config, new Reflector());
    const request = {
      method: 'POST',
      url: '/api/v1/workspaces/w1/integrations',
      headers: {},
    };

    let thrown: unknown;
    try {
      guard.canActivate(context(AdminController, request));
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toMatchObject({ code: 'csrf_failed' });
  });
});
