// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it, vi } from 'vitest';

import { FixedClock } from '../../common/clock';
import { asBotId, asContactId, asWorkspaceId } from '../../db/ids';
import type { BotEntity } from '../bots';
import { EmailIdentityService } from './email-identity.service';

const NOW = new Date('2026-12-03T00:00:00.000Z');
const CONTACT_ID = asContactId('0190b000-0000-7000-8000-000000000001');
const BOT_ID = asBotId('0190b000-0000-7000-8000-000000000002');
const WORKSPACE_ID = asWorkspaceId('0190b000-0000-7000-8000-000000000003');

function setup(valid = true, allowed = true) {
  const manager = {};
  const ds = {
    transaction: vi.fn(async (callback: (transaction: unknown) => Promise<unknown>) =>
      callback(manager),
    ),
  };
  const codes = {
    issue: vi.fn().mockResolvedValue(allowed),
    consume: vi.fn().mockResolvedValue(valid),
  };
  const email = { send: vi.fn().mockResolvedValue(undefined) };
  const config = { widgetSecret: Buffer.alloc(32, 11) };
  const service = new EmailIdentityService(
    ds as never,
    codes as never,
    email as never,
    new FixedClock(NOW),
    config as never,
  );
  const visitor = {
    claims: { contactId: CONTACT_ID, botId: BOT_ID, workspaceId: WORKSPACE_ID },
    bot: { id: BOT_ID } as unknown as BotEntity,
  };
  return { service, codes, email, manager, visitor };
}

describe('EmailIdentityService', () => {
  it('sends a short code while persisting keyed hashes in the visitor transaction', async () => {
    const { service, codes, email, manager, visitor } = setup();

    await service.request(visitor, ' Buyer@Example.com ');

    expect(codes.issue).toHaveBeenCalledWith(
      manager,
      expect.objectContaining({
        workspaceId: WORKSPACE_ID,
        botId: BOT_ID,
        contactId: CONTACT_ID,
        emailHash: expect.any(Buffer) as unknown as Buffer,
        codeHash: expect.any(Buffer) as unknown as Buffer,
        expiresAt: new Date('2026-12-03T00:10:00.000Z'),
        now: NOW,
      }),
    );
    const queuedEmail = email.send.mock.calls[0] as unknown as
      [string, string, { code: string }, { manager: unknown }] | undefined;
    expect(queuedEmail?.[0]).toBe('visitor_identity_code');
    expect(queuedEmail?.[1]).toBe('buyer@example.com');
    expect(queuedEmail?.[2].code).toMatch(/^\d{6}$/);
    expect(queuedEmail?.[3]).toEqual({ manager });
    expect(JSON.stringify(codes.issue.mock.calls[0]?.[1])).not.toContain('buyer@example.com');
  });

  it('returns a session-local subject only after the matching email code is consumed', async () => {
    const { service, codes, visitor } = setup();

    await expect(service.verify(visitor, 'Buyer@Example.com', '123456')).resolves.toEqual({
      externalId: `email:${CONTACT_ID}`,
      email: 'buyer@example.com',
      expiresAt: null,
      verificationMethod: 'email_otp',
    });
    expect(codes.consume).toHaveBeenCalledWith(
      WORKSPACE_ID,
      BOT_ID,
      CONTACT_ID,
      expect.any(Buffer),
      expect.any(Buffer),
      NOW,
    );
  });

  it('fails closed for an invalid code and suppresses requests above the session limit', async () => {
    const invalid = setup(false);
    await expect(
      invalid.service.verify(invalid.visitor, 'buyer@example.com', '123456'),
    ).rejects.toMatchObject({
      code: 'unauthorized',
    });

    const suppressed = setup(true, false);
    await expect(
      suppressed.service.request(suppressed.visitor, 'buyer@example.com'),
    ).resolves.toBeUndefined();
    expect(suppressed.email.send).not.toHaveBeenCalled();
  });
});
