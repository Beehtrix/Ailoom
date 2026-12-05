// SPDX-License-Identifier: AGPL-3.0-only
import { z } from 'zod';

import type { RenderedEmail, TemplateContext } from './layout';
import { BUTTON_STYLE, NOTE_STYLE, PARA_STYLE, emailDocument, html, siteLink } from './layout';

export const procedureFollowUpDataSchema = z.object({
  runId: z.uuid(),
  workspaceId: z.uuid(),
  conversationId: z.uuid(),
  taskName: z.string().min(1).max(100),
  followUpNumber: z.number().int().min(1).max(3),
});

export type ProcedureFollowUpData = z.infer<typeof procedureFollowUpDataSchema>;

export function renderProcedureFollowUp(
  data: ProcedureFollowUpData,
  ctx: TemplateContext,
): RenderedEmail {
  const link = siteLink(
    ctx.publicUrl,
    `/w/${data.workspaceId}/conversations/${data.conversationId}`,
  );
  return {
    subject: 'Update on your support task',
    text: [
      `Your ${data.taskName} request is still in progress.`,
      '',
      `Open the conversation for the latest update: ${link}`,
      '',
      'You opted in to task updates. Reply STOP EMAIL UPDATES in the conversation to turn them off.',
    ].join('\n'),
    html: emailDocument(
      ctx,
      'Task update',
      html`
        <p style="${PARA_STYLE}">
          Your <strong>${data.taskName}</strong> request is still in progress.
        </p>
        <p><a href="${link}" style="${BUTTON_STYLE}">Open conversation</a></p>
        <p style="${NOTE_STYLE}">
          You opted in to task updates. Reply STOP EMAIL UPDATES in the conversation to turn them
          off.
        </p>
      `,
    ),
  };
}
