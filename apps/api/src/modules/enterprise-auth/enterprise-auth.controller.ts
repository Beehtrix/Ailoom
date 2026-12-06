// SPDX-License-Identifier: AGPL-3.0-only
import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import { Inject } from '@nestjs/common';
import type { NodeRequest, NodeResponse } from '@nestjs/platform-node';

import { APP_CONFIG, type AppConfig } from '../../common/config';
import { clientIp } from '../../common/security/client-ip';
import { asWorkspaceId } from '../../db/ids';
import { CurrentPrincipal, Public, RequireRole, SessionOnly, sessionCookies } from '../auth';
import type { Principal } from '../auth';
import { scimPatchRequestSchema, scimUserRequestSchema } from './enterprise-auth.schemas';
import { EnterpriseAuthService } from './enterprise-auth.service';

function requestMeta(request: NodeRequest) {
  const userAgent = request.headers['user-agent'];
  return {
    userAgent: typeof userAgent === 'string' ? userAgent.slice(0, 500) : '',
    ip: clientIp(request),
  };
}

function go(response: NodeResponse, location: string): void {
  response.statusCode = HttpStatus.FOUND;
  response.setHeader('Location', location);
  response.end();
}

/** Workspace administrators configure SSO and rotate one-time SCIM credentials. */
@Controller('v1/workspaces')
export class EnterpriseAuthAdminController {
  constructor(private readonly enterprise: EnterpriseAuthService) {}

  @Get(':workspaceId/sso')
  @RequireRole('admin')
  @SessionOnly()
  settings(@Param('workspaceId') workspaceId: string) {
    return this.enterprise.settings(asWorkspaceId(workspaceId));
  }

  @Put(':workspaceId/sso')
  @RequireRole('admin')
  @SessionOnly()
  configure(
    @CurrentPrincipal() principal: Principal,
    @Param('workspaceId') workspaceId: string,
    @Body() body: unknown,
  ) {
    return this.enterprise.configure(asWorkspaceId(workspaceId), principal.userId, body);
  }

  @Get(':workspaceId/scim')
  @RequireRole('admin')
  @SessionOnly()
  scimStatus(@Param('workspaceId') workspaceId: string) {
    return this.enterprise.scimStatus(asWorkspaceId(workspaceId));
  }

  @Post(':workspaceId/scim-token')
  @RequireRole('admin')
  @SessionOnly()
  @HttpCode(HttpStatus.CREATED)
  rotateScimToken(
    @CurrentPrincipal() principal: Principal,
    @Param('workspaceId') workspaceId: string,
  ) {
    return this.enterprise.rotateScimToken(asWorkspaceId(workspaceId), principal.userId);
  }
}

/** IdP initiated network callbacks are public routes; callback state and signatures authorize them. */
@Public()
@Controller('v1/sso')
export class FederatedLoginController {
  constructor(
    private readonly enterprise: EnterpriseAuthService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  @Get(':workspaceSlug/login')
  async start(
    @Param('workspaceSlug') workspaceSlug: string,
    @Res() response: NodeResponse,
  ): Promise<void> {
    try {
      go(response, await this.enterprise.startLogin(workspaceSlug));
    } catch {
      go(response, `${this.config.publicUrl.origin}/?auth_error=sso_failed`);
    }
  }

  @Get(':workspaceSlug/oidc/callback')
  async oidcCallback(
    @Param('workspaceSlug') workspaceSlug: string,
    @Query('state') state: string | undefined,
    @Query('code') code: string | undefined,
    @Req() request: NodeRequest,
    @Res() response: NodeResponse,
  ): Promise<void> {
    try {
      if (
        typeof state !== 'string' ||
        state.length > 256 ||
        typeof code !== 'string' ||
        code.length > 8_000
      ) {
        throw new Error('Invalid SSO response.');
      }
      const tokens = await this.enterprise.completeOidc({
        workspaceSlug,
        state,
        code,
        meta: requestMeta(request),
      });
      response.setHeader('Set-Cookie', sessionCookies(tokens, this.config));
      go(response, `${this.config.publicUrl.origin}/`);
    } catch {
      go(response, `${this.config.publicUrl.origin}/?auth_error=sso_failed`);
    }
  }

  @Post(':workspaceSlug/saml/callback')
  async samlCallback(
    @Param('workspaceSlug') workspaceSlug: string,
    @Body() body: Record<string, unknown>,
    @Req() request: NodeRequest,
    @Res() response: NodeResponse,
  ): Promise<void> {
    try {
      const samlResponse = body['SAMLResponse'];
      const relayState = body['RelayState'];
      if (
        typeof samlResponse !== 'string' ||
        samlResponse.length > 64_000 ||
        typeof relayState !== 'string' ||
        relayState.length > 256
      ) {
        throw new Error('Invalid SAML response.');
      }
      const tokens = await this.enterprise.completeSaml({
        workspaceSlug,
        samlResponse,
        relayState,
        meta: requestMeta(request),
      });
      response.setHeader('Set-Cookie', sessionCookies(tokens, this.config));
      go(response, `${this.config.publicUrl.origin}/`);
    } catch {
      go(response, `${this.config.publicUrl.origin}/?auth_error=sso_failed`);
    }
  }

  @Get(':workspaceSlug/saml/metadata')
  async samlMetadata(
    @Param('workspaceSlug') workspaceSlug: string,
    @Res() response: NodeResponse,
  ): Promise<void> {
    const xml = await this.enterprise.samlMetadata(workspaceSlug);
    response.statusCode = HttpStatus.OK;
    response.setHeader('Content-Type', 'application/samlmetadata+xml; charset=utf-8');
    response.end(xml);
  }
}

/** SCIM bearer tokens are stored as a hash and checked in constant time. */
@Public()
@Controller('scim/v2/:workspaceId/Users')
export class ScimUsersController {
  constructor(private readonly enterprise: EnterpriseAuthService) {}

  @Get()
  async list(
    @Param('workspaceId') workspaceId: string,
    @Headers('authorization') authorization: string | undefined,
    @Query('startIndex') startIndexRaw?: string,
    @Query('count') countRaw?: string,
  ) {
    const id = asWorkspaceId(workspaceId);
    await this.enterprise.authenticateScim(id, authorization);
    const startIndex = Math.max(1, Number.parseInt(startIndexRaw ?? '1', 10) || 1);
    const count = Math.min(100, Math.max(1, Number.parseInt(countRaw ?? '100', 10) || 100));
    return this.enterprise.listScim(id, startIndex, count);
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  async create(
    @Param('workspaceId') workspaceId: string,
    @Headers('authorization') authorization: string | undefined,
    @Body() body: unknown,
  ) {
    const id = asWorkspaceId(workspaceId);
    await this.enterprise.authenticateScim(id, authorization);
    return this.enterprise.scimUpsert(id, scimUserRequestSchema.parse(body));
  }

  @Get(':externalId')
  async get(
    @Param('workspaceId') workspaceId: string,
    @Param('externalId') externalId: string,
    @Headers('authorization') authorization: string | undefined,
  ) {
    const id = asWorkspaceId(workspaceId);
    await this.enterprise.authenticateScim(id, authorization);
    return this.enterprise.scimGet(id, externalId);
  }

  @Put(':externalId')
  @HttpCode(HttpStatus.OK)
  async replace(
    @Param('workspaceId') workspaceId: string,
    @Param('externalId') externalId: string,
    @Headers('authorization') authorization: string | undefined,
    @Body() body: unknown,
  ) {
    const id = asWorkspaceId(workspaceId);
    await this.enterprise.authenticateScim(id, authorization);
    return this.enterprise.scimUpsert(id, scimUserRequestSchema.parse(body), externalId);
  }

  @Patch(':externalId')
  @HttpCode(HttpStatus.OK)
  async patch(
    @Param('workspaceId') workspaceId: string,
    @Param('externalId') externalId: string,
    @Headers('authorization') authorization: string | undefined,
    @Body() body: unknown,
  ) {
    const id = asWorkspaceId(workspaceId);
    await this.enterprise.authenticateScim(id, authorization);
    const operations = scimPatchRequestSchema.parse(body).Operations;
    const active = operations.flatMap((operation) => {
      const value = operation.value;
      if (operation.path?.toLowerCase() === 'active' && typeof value === 'boolean') return [value];
      if (
        typeof value === 'object' &&
        value !== null &&
        typeof (value as { active?: unknown }).active === 'boolean'
      ) {
        return [(value as { active: boolean }).active];
      }
      return [];
    });
    if (active.length !== 1) throw new Error('Only one active membership update is supported.');
    return this.enterprise.scimPatch(id, externalId, active[0] ?? false);
  }

  @Delete(':externalId')
  @HttpCode(HttpStatus.NO_CONTENT)
  async delete(
    @Param('workspaceId') workspaceId: string,
    @Param('externalId') externalId: string,
    @Headers('authorization') authorization: string | undefined,
  ): Promise<void> {
    const id = asWorkspaceId(workspaceId);
    await this.enterprise.authenticateScim(id, authorization);
    await this.enterprise.scimDelete(id, externalId);
  }
}
