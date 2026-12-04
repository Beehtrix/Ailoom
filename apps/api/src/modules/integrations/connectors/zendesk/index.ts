// SPDX-License-Identifier: AGPL-3.0-only
import { Inject, Injectable, Optional } from '@nestjs/common';

import type { IntegrationEventType } from '@app/shared';

import { APP_CONFIG, type AppConfig } from '../../../../common/config';
import type { ConnectorHandleResult, IntegrationConnection, IntegrationEvent } from '../connector';
import { contactIdentity, contactResult, readProviderResponse } from '../provider-contact';
import {
  CONNECTOR_FETCH,
  ConnectorRejectedError,
  RestCrmConnector,
  type ConnectorFetch,
} from '../rest-crm-connector';

const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/gu; // eslint-disable-line no-control-regex

@Injectable()
export class ZendeskConnector extends RestCrmConnector {
  constructor(
    @Inject(APP_CONFIG) config: AppConfig,
    @Optional() @Inject(CONNECTOR_FETCH) fetcher?: ConnectorFetch,
  ) {
    super(
      {
        provider: 'zendesk',
        capabilities: ['contacts', 'tickets'],
        baseUrl: 'https://example.zendesk.com',
        healthPath: '/api/v2/users/me.json',
        contactPath: '/api/v2/users/create_or_update.json',
        contactObjectType: 'user',
        handoffPath: null,
        handoffObjectType: null,
        timelinePath: null,
        requiresBaseUrl: true,
      },
      config,
      fetcher,
    );
  }

  override supportsEvent(type: IntegrationEventType): boolean {
    return type === 'contact.created' || type === 'contact.updated' || type === 'handoff.requested';
  }

  protected override requestHeaders(connection: IntegrationConnection): Record<string, string> {
    const authorization =
      connection.credentials.authMode === 'api_key'
        ? `Basic ${Buffer.from(`${connection.credentials.authUser ?? ''}/token:${connection.credentials.accessToken}`).toString('base64')}`
        : `Bearer ${connection.credentials.accessToken}`;
    return { authorization };
  }

  override async handle(
    event: IntegrationEvent,
    connection: IntegrationConnection,
  ): Promise<ConnectorHandleResult> {
    if (event.type === 'handoff.requested') {
      const data = asRecord(event.data);
      const conversationId =
        typeof data?.['conversationId'] === 'string' ? data['conversationId'] : event.aggregateId;
      const requester = asRecord(data?.['requester']);
      const requesterEmail = requester?.['email'];
      const requesterName = requester?.['name'];
      const safeRequesterName =
        typeof requesterName === 'string'
          ? requesterName.replace(CONTROL_CHARACTERS, ' ').trim().slice(0, 200)
          : '';
      const summary = safeSummary(data?.['summary']);
      const taskStatus = safeTaskStatus(data?.['taskStatus']);
      const safeRequester =
        typeof requesterEmail === 'string' &&
        /^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(requesterEmail) &&
        safeRequesterName !== ''
          ? { name: safeRequesterName, email: requesterEmail.toLowerCase() }
          : undefined;
      const existingResponse = await this.request(
        connection,
        `/api/v2/tickets.json?external_id=${encodeURIComponent(conversationId)}&per_page=100`,
        'GET',
      );
      const existing = await readProviderResponse(existingResponse, 'zendesk');
      const existingTickets = getTickets(existing);
      if (existingTickets.length > 1 || hasNextPage(existing)) {
        throw new ConnectorRejectedError(
          'Zendesk returned multiple tickets or a paginated result for one AiLoom conversation',
          409,
        );
      }
      const existingTicketId =
        existingTickets[0] === undefined ? undefined : getTicketRecordId(existingTickets[0]);
      if (existingTicketId !== undefined) {
        return contactResult(event, existingResponse, existingTicketId, 'ticket');
      }
      const response = await this.request(
        connection,
        '/api/v2/tickets.json',
        'POST',
        {
          ticket: {
            subject: `AiLoom handoff ${conversationId}`,
            comment: {
              body: [
                'A customer requested a teammate.',
                `AiLoom task status: ${taskStatus}`,
                ...(summary === null ? [] : [`Summary: ${summary}`]),
                `Review conversation ${conversationId} in AiLoom.`,
              ].join('\n'),
              public: false,
            },
            external_id: conversationId,
            tags: ['ailoom', 'handoff'],
            ...(safeRequester === undefined ? {} : { requester: safeRequester }),
          },
        },
        event.id,
      );
      const result = await readProviderResponse(response, 'zendesk');
      return contactResult(event, response, getTicketId(result), 'ticket');
    }
    const identity = contactIdentity(event);
    if (identity === null || (identity.email === '' && identity.externalId === null)) {
      return { skippedReason: 'missing_identity' };
    }
    if (identity.name === '') return { skippedReason: 'missing_name' };
    const user = {
      name: identity.name,
      ...(identity.email === '' ? {} : { email: identity.email }),
      ...(identity.externalId === null ? {} : { external_id: identity.externalId }),
    };
    const response = await this.request(
      connection,
      '/api/v2/users/create_or_update.json',
      'POST',
      { user },
      event.id,
    );
    const result = await readProviderResponse(response, 'zendesk');
    return contactResult(event, response, getId(result), 'user');
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null;
}

function getId(value: unknown): string | undefined {
  if (typeof value !== 'object' || value === null || !('user' in value)) return undefined;
  const user = value.user;
  if (typeof user !== 'object' || user === null || !('id' in user)) return undefined;
  return typeof user.id === 'string' || typeof user.id === 'number' ? String(user.id) : undefined;
}

function getTicketId(value: unknown): string | undefined {
  return getTicketRecordId(asRecord(value)?.['ticket']);
}

function getTicketRecordId(value: unknown): string | undefined {
  const id = asRecord(value)?.['id'];
  return typeof id === 'string' || typeof id === 'number' ? String(id) : undefined;
}

function getTickets(value: unknown): unknown[] {
  const tickets = asRecord(value)?.['tickets'];
  return Array.isArray(tickets) ? tickets : [];
}

function hasNextPage(value: unknown): boolean {
  const nextPage = asRecord(value)?.['next_page'];
  return typeof nextPage === 'string' && nextPage !== '';
}

function safeSummary(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const cleaned = value.replace(CONTROL_CHARACTERS, ' ').trim();
  return cleaned === '' ? null : cleaned.slice(0, 800);
}

function safeTaskStatus(value: unknown): string {
  return typeof value === 'string' && /^[a-z_]{1,40}$/u.test(value) ? value : 'human_requested';
}
