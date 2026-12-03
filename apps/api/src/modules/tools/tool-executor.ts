// SPDX-License-Identifier: AGPL-3.0-only
import type { BotToolDto } from '@app/shared';

import { AppError } from '../../common/errors';
import { safeFetch, toolPolicy } from '../../common/safe-fetch';
import { callMcpTool } from './mcp-client';
import {
  assertToolResourceOwner,
  buildToolUrl,
  projectToolResponse,
  validateToolArguments,
} from './tool-policy';

export interface ToolVisitorIdentity {
  externalId: string | null;
  email: string | null;
}

/** Executes a configured GET and returns only its explicitly allowed visitor-visible fields. */
export async function executeReadOnlyTool(
  tool: BotToolDto,
  arguments_: unknown,
  signal: AbortSignal,
  allowDisabled = false,
  auth: { headerName: string; token: string } | null = null,
  allowMockFixture = false,
  identity: ToolVisitorIdentity | null = null,
): Promise<Record<string, unknown>> {
  if (!tool.enabled && !allowDisabled) throw new AppError('not_found');
  const identityBindings = tool.query.filter((binding) => binding.source === 'identity');
  const hasCustomerFields = tool.responseFields.some(
    (field) => field.classification === 'customer',
  );
  if (
    hasCustomerFields &&
    (identityBindings.length === 0 ||
      tool.resourceOwner === null ||
      tool.resourceOwner === undefined ||
      !identityBindings.some((binding) => binding.field === tool.resourceOwner?.identityField))
  ) {
    throw new AppError('validation_failed');
  }
  if ((identityBindings.length > 0 || hasCustomerFields) && identity === null) {
    throw new AppError('unauthorized');
  }
  if (tool.mockResponse !== null) {
    if (!allowMockFixture) throw new AppError('validation_failed');
    assertToolResourceOwner(tool, tool.mockResponse, identity);
    return tool.mockResponse;
  }
  if (tool.transport === 'mcp') {
    if (tool.remoteToolName === null || !tool.readOnlyApproved || !tool.schemaApproved) {
      throw new AppError('validation_failed');
    }
    let response: Record<string, unknown>;
    try {
      response = await callMcpTool(
        tool.endpoint,
        tool.remoteToolName,
        validateToolArguments(tool, arguments_),
        tool.timeoutMs,
        auth === null ? null : { name: auth.headerName, value: auth.token },
        signal,
      );
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw new AppError('internal_error');
    }
    return projectToolResponse(tool, response);
  }
  const target = buildToolUrl(tool, arguments_, identity);
  let response: Response;
  try {
    response = await safeFetch(
      target,
      {
        method: 'GET',
        signal,
        headers: {
          accept: 'application/json',
          ...(auth === null ? {} : { [auth.headerName]: auth.token }),
        },
      },
      toolPolicy(target.hostname, tool.timeoutMs),
    );
  } catch {
    // Never surface remote host details or response text to the model or visitor.
    throw new AppError('internal_error');
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    throw new AppError('internal_error');
  }
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new AppError('internal_error');
  }
  assertToolResourceOwner(tool, body, identity);
  return projectToolResponse(tool, body);
}
