// SPDX-License-Identifier: MIT
import { z } from 'zod';

import { INTEGRATION_EVENT_TYPES, integrationEventTypeSchema } from './integrations.js';

export const WEBHOOK_STATUSES = ['active', 'paused'] as const;
export const WEBHOOK_DELIVERY_STATUSES = [
  'pending',
  'retrying',
  'delivered',
  'failed',
  'skipped',
] as const;
export const WEBHOOK_DESTINATIONS = ['signed', 'slack'] as const;

export const webhookStatusSchema = z.enum(WEBHOOK_STATUSES);
export const webhookDeliveryStatusSchema = z.enum(WEBHOOK_DELIVERY_STATUSES);
export const webhookDestinationSchema = z.enum(WEBHOOK_DESTINATIONS);

export const createWebhookRequestSchema = z
  .object({
    destination: webhookDestinationSchema.default('signed'),
    url: z.url({ protocol: /^https?$/ }).max(2048),
    events: z.array(integrationEventTypeSchema).min(1).max(INTEGRATION_EVENT_TYPES.length),
  })
  .superRefine((request, context) => {
    if (request.destination === 'signed') return;

    let url: URL;
    try {
      url = new URL(request.url);
    } catch {
      return;
    }
    if (
      url.protocol !== 'https:' ||
      url.hostname !== 'hooks.slack.com' ||
      (url.port !== '' && url.port !== '443') ||
      url.username !== '' ||
      url.password !== '' ||
      url.search !== '' ||
      url.hash !== '' ||
      !/^\/services\/[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+\/?$/u.test(url.pathname)
    ) {
      context.addIssue({
        code: 'custom',
        path: ['url'],
        message: 'Use a Slack incoming webhook URL from hooks.slack.com.',
      });
    }
    if (request.events.length !== 1 || request.events[0] !== 'handoff.requested') {
      context.addIssue({
        code: 'custom',
        path: ['events'],
        message: 'Slack destinations only support handoff.requested events.',
      });
    }
  });

export const webhookSchema = z.object({
  id: z.string(),
  workspaceId: z.string(),
  destination: webhookDestinationSchema,
  url: z.string(),
  events: z.array(integrationEventTypeSchema),
  status: webhookStatusSchema,
  createdAt: z.string(),
  updatedAt: z.string(),
  lastError: z.string().nullable(),
});

export const createdWebhookSchema = z.object({
  webhook: webhookSchema,
  secret: z.string().optional(),
});

export const webhookDeliverySchema = z.object({
  id: z.string(),
  workspaceId: z.string(),
  webhookId: z.string(),
  eventId: z.string(),
  eventType: integrationEventTypeSchema,
  status: webhookDeliveryStatusSchema,
  statusCode: z.number().int().nullable(),
  durationMs: z.number().int().nullable(),
  attemptCount: z.number().int(),
  lastError: z.string().nullable(),
  nextAttemptAt: z.string().nullable(),
  deliveredAt: z.string().nullable(),
  createdAt: z.string(),
});

export type CreateWebhookRequest = z.input<typeof createWebhookRequestSchema>;
export type WebhookDto = z.infer<typeof webhookSchema>;
export type CreatedWebhook = z.infer<typeof createdWebhookSchema>;
export type WebhookDeliveryDto = z.infer<typeof webhookDeliverySchema>;
export type WebhookDestination = z.infer<typeof webhookDestinationSchema>;
