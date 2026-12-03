// SPDX-License-Identifier: AGPL-3.0-only
import { z } from 'zod';

import type { RenderedEmail, TemplateContext } from './layout';
import { emailDocument, html, NOTE_STYLE, PARA_STYLE } from './layout';

export const visitorIdentityCodeDataSchema = z.object({
  code: z.string().regex(/^\d{6}$/),
});
export type VisitorIdentityCodeData = z.infer<typeof visitorIdentityCodeDataSchema>;

export function renderVisitorIdentityCode(
  data: VisitorIdentityCodeData,
  ctx: TemplateContext,
): RenderedEmail {
  return {
    subject: `Your ${ctx.productName} verification code`,
    text: [
      `Your ${ctx.productName} verification code is ${data.code}.`,
      '',
      'It expires in 10 minutes and can be used once. If you did not request it, you can ignore this email.',
    ].join('\n'),
    html: emailDocument(
      ctx,
      'Verify your email',
      html`<p style="${PARA_STYLE}">Your ${ctx.productName} verification code is:</p>
        <p style="${PARA_STYLE}; font-size: 28px; font-weight: 700; letter-spacing: 0.2em">
          ${data.code}
        </p>
        <p style="${NOTE_STYLE}">
          It expires in 10 minutes and can be used once. If you did not request it, you can ignore
          this email.
        </p>`,
    ),
  };
}
