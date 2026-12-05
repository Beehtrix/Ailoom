// SPDX-License-Identifier: AGPL-3.0-only
import { Inject } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import { DataSource } from 'typeorm';
import { z } from 'zod';

import { APP_CONFIG, type AppConfig } from '../../common/config';
import { type JobContext, type JobHandler, JobProcessor } from '../../jobs';
import { EMAIL_SEND_JOB } from './email.service';
import { MAILER, type Mailer } from './mailer';
import { renderTemplate, type EmailTemplateName, type TemplateContext } from './templates';
import { procedureFollowUpDataSchema } from './templates/procedure-followup';

/**
 * Renders one queued `email.send` envelope with the template's schema as the source of truth
 * and hands it to the configured transport. A failed send throws, so pg-boss retries (5
 * attempts, exponential backoff) and records the error on the job.
 */
@JobProcessor(EMAIL_SEND_JOB)
export class EmailProcessor implements JobHandler<z.infer<typeof EMAIL_SEND_JOB.schema>> {
  constructor(
    @Inject(MAILER) private readonly mailer: Mailer,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly logger: PinoLogger,
    @Inject(DataSource) private readonly ds: DataSource,
  ) {
    this.logger.setContext(EmailProcessor.name);
  }

  async handle(
    payload: { template: EmailTemplateName; to: string; data: Record<string, unknown> },
    ctx: JobContext,
  ): Promise<void> {
    if (payload.template === 'procedure_followup') {
      const followUp = procedureFollowUpDataSchema.parse(payload.data);
      const active = await this.ds.query<{ allowed: boolean }[]>(
        `SELECT true AS allowed
           FROM bot_procedure_runs r
           JOIN contacts c
             ON c.workspace_id = r.workspace_id AND c.id = r.contact_id
            AND c.identity_verified_at IS NOT NULL
            AND c.identity_verified_email = $4
           JOIN bot_procedure_followup_preferences p
             ON p.workspace_id = r.workspace_id AND p.contact_id = r.contact_id
            AND p.email_enabled = true
          WHERE r.workspace_id = $1 AND r.id = $2 AND r.conversation_id = $3
            AND r.status IN ('waiting_external', 'waiting_approval')
            AND r.deadline > now()
          LIMIT 1`,
        [followUp.workspaceId, followUp.runId, followUp.conversationId, payload.to],
      );
      if (active[0]?.allowed !== true) {
        this.logger.info({ runId: followUp.runId }, 'procedure email follow-up suppressed');
        return;
      }
    }
    const context: TemplateContext = {
      publicUrl: this.config.publicUrl,
      productName: this.config.productName,
    };
    const rendered = renderTemplate(payload.template, payload.data, context);
    try {
      await this.mailer.send({ to: payload.to, ...rendered });
    } catch (error) {
      this.logger.error(
        { err: error, to: payload.to, attempt: ctx.attempt },
        'email delivery failed',
      );
      throw error;
    }
    this.logger.info({ to: payload.to, template: payload.template }, 'email sent');
  }
}
