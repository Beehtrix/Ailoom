// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it, vi } from 'vitest';

import { FixedClock } from '../../common/clock';
import { asBotId, asContactId, asWorkspaceId } from '../../db/ids';
import type { BotEntity } from '../bots';
import type { ContactEntity } from '../conversations';
import type { ContactsRepository } from '../conversations';
import type { CurrentVisitorData } from './widget-rate-limits';
import { WidgetService } from './widget.service';

const CONTACT_ID = asContactId('0190b000-0000-7000-8000-000000000001');
const BOT_ID = asBotId('0190b000-0000-7000-8000-000000000002');
const WORKSPACE_ID = asWorkspaceId('0190b000-0000-7000-8000-000000000003');
const NOW = new Date('2026-01-01T00:00:00Z');

function contact(overrides: Partial<ContactEntity> = {}): ContactEntity {
  return {
    id: CONTACT_ID,
    workspaceId: WORKSPACE_ID,
    externalId: null,
    email: null,
    name: null,
    identityVerifiedAt: null,
    identityVerificationMethod: null,
    identityAssertionExpiresAt: null,
    attributes: null,
    firstSeenAt: NOW,
    lastSeenAt: NOW,
    lastEmailedAt: null,
    ...overrides,
  } as ContactEntity;
}

function visitor(): CurrentVisitorData {
  return {
    claims: { contactId: CONTACT_ID, botId: BOT_ID, workspaceId: WORKSPACE_ID },
    bot: {} as BotEntity,
  };
}

function service(row: ContactEntity, claimed: ContactEntity | null = null) {
  const getById = vi.fn().mockResolvedValue(row);
  const findByExternalId = vi.fn().mockResolvedValue(claimed);
  const updateById = vi.fn((_workspaceId: unknown, _id: unknown, patch: Record<string, unknown>) =>
    Promise.resolve(Object.assign({}, row, patch) as ContactEntity),
  );
  const contacts = {
    getById,
    findByExternalId,
    updateById,
  } as unknown as ContactsRepository;
  const events = { emit: vi.fn() };
  const dataSource = {
    transaction: vi.fn(async (callback: (manager: unknown) => Promise<ContactEntity>) =>
      callback({}),
    ),
  };
  const emailIdentity = {
    request: vi.fn().mockResolvedValue(undefined),
    verify: vi.fn().mockResolvedValue({
      externalId: `email:${CONTACT_ID}`,
      email: 'verified@example.com',
      expiresAt: null,
      verificationMethod: 'email_otp',
    }),
  };
  const instance = new WidgetService(
    new FixedClock(NOW),
    {} as never,
    {} as never,
    contacts,
    {} as never,
    {} as never,
    {} as never,
    events as never,
    dataSource as never,
    {
      verify: vi.fn().mockResolvedValue({
        externalId: 'verified-42',
        email: 'verified@example.com',
        expiresAt: new Date('2026-01-01T00:02:00Z'),
        verificationMethod: 'host_assertion',
      }),
    } as never,
    emailIdentity as never,
  );
  return { instance, contacts, events, findByExternalId, updateById, emailIdentity };
}

describe('WidgetService.identify', () => {
  it('does not provide browser-claimed identity as a protected tool binding', async () => {
    const { instance } = service(contact({ externalId: 'browser-claimed-id' }));

    await expect(instance.toolIdentity(visitor())).resolves.toBeNull();
  });

  it('only returns identity fields established by the verification method', async () => {
    const host = service(
      contact({
        externalId: 'customer-42',
        identityVerifiedAt: NOW,
        identityVerificationMethod: 'host_assertion',
        identityVerifiedEmail: 'verified@example.com',
      }),
    );
    const email = service(
      contact({
        externalId: `email:${CONTACT_ID}`,
        email: 'someone-else@example.com',
        identityVerifiedAt: NOW,
        identityVerificationMethod: 'email_otp',
        identityVerifiedEmail: 'verified@example.com',
      }),
    );

    await expect(host.instance.toolIdentity(visitor())).resolves.toEqual({
      externalId: 'customer-42',
      email: 'verified@example.com',
    });
    await expect(email.instance.toolIdentity(visitor())).resolves.toEqual({
      externalId: null,
      email: 'verified@example.com',
    });
  });

  it('merges identity attributes without replacing existing contact fields', async () => {
    const { instance, events, updateById } = service(
      contact({ email: 'existing@example.com', name: 'Existing', attributes: { plan: 'free' } }),
    );

    await expect(
      instance.identify(visitor(), {
        externalId: 'customer-42',
        attributes: { plan: 'pro', region: 'eu' },
      }),
    ).resolves.toMatchObject({
      contactId: CONTACT_ID,
      externalId: 'customer-42',
      email: 'existing@example.com',
      name: 'Existing',
      attributes: { plan: 'pro', region: 'eu' },
    });
    expect(updateById).toHaveBeenCalledWith(
      WORKSPACE_ID,
      CONTACT_ID,
      expect.objectContaining({
        externalId: 'customer-42',
        attributes: { plan: 'pro', region: 'eu' },
      }),
      expect.anything(),
    );
    expect(events.emit).toHaveBeenCalledWith('contact.updated', {
      workspaceId: WORKSPACE_ID,
      contactId: CONTACT_ID,
    });
  });

  it('stores identity as verified only after assertion verification', async () => {
    const { instance, updateById } = service(contact());

    await instance.identify(visitor(), { assertion: 'signed-assertion' });

    expect(updateById).toHaveBeenCalledWith(
      WORKSPACE_ID,
      CONTACT_ID,
      expect.objectContaining({
        externalId: 'verified-42',
        email: 'verified@example.com',
        identityVerifiedAt: NOW,
        identityVerificationMethod: 'host_assertion',
        identityAssertionExpiresAt: new Date('2026-01-01T00:02:00Z'),
      }),
      expect.anything(),
    );
  });

  it('lets a valid assertion replace an unverified browser claimed identity', async () => {
    const { instance, updateById } = service(contact({ externalId: 'browser-claimed-id' }));

    await instance.identify(visitor(), { assertion: 'signed-assertion' });

    expect(updateById).toHaveBeenCalledWith(
      WORKSPACE_ID,
      CONTACT_ID,
      expect.objectContaining({ externalId: 'verified-42', identityVerifiedAt: NOW }),
      expect.anything(),
    );
  });

  it('verifies an email code and records only that email as verified', async () => {
    const { instance, updateById } = service(contact());

    await instance.identify(visitor(), { email: 'verified@example.com', code: '123456' });

    expect(updateById).toHaveBeenCalledWith(
      WORKSPACE_ID,
      CONTACT_ID,
      expect.objectContaining({
        externalId: `email:${CONTACT_ID}`,
        email: 'verified@example.com',
        identityVerifiedAt: NOW,
        identityVerificationMethod: 'email_otp',
        identityVerifiedEmail: 'verified@example.com',
        identityAssertionExpiresAt: null,
      }),
      expect.anything(),
    );
  });

  it('requests email codes through the session-bound verifier', async () => {
    const { instance, emailIdentity } = service(contact());

    await expect(
      instance.requestIdentityCode(visitor(), { email: 'visitor@example.com' }),
    ).resolves.toEqual({
      sent: true,
    });
    expect(emailIdentity.request).toHaveBeenCalledWith(visitor(), 'visitor@example.com');
  });

  it('rejects an external id claimed by another contact', async () => {
    const other = contact({ id: asContactId('0190b000-0000-7000-8000-000000000004') });
    const { instance, events, updateById } = service(contact(), other);

    await expect(instance.identify(visitor(), { externalId: 'customer-42' })).rejects.toMatchObject(
      {
        code: 'conflict',
      },
    );
    expect(updateById).not.toHaveBeenCalled();
    expect(events.emit).not.toHaveBeenCalled();
  });

  it('does not allow an identified visitor to change external identity', async () => {
    const { instance, events, findByExternalId, updateById } = service(
      contact({ externalId: 'customer-41' }),
    );

    await expect(instance.identify(visitor(), { externalId: 'customer-42' })).rejects.toMatchObject(
      {
        code: 'conflict',
      },
    );
    expect(findByExternalId).not.toHaveBeenCalled();
    expect(updateById).not.toHaveBeenCalled();
    expect(events.emit).not.toHaveBeenCalled();
  });

  it('rejects invalid input and oversized merged attributes before writing', async () => {
    const { instance, events, updateById } = service(contact());

    await expect(instance.identify(visitor(), { externalId: '' })).rejects.toMatchObject({
      code: 'validation_failed',
    });
    await expect(
      instance.identify(visitor(), {
        externalId: 'customer-42',
        attributes: { note: 'x'.repeat(16_385) },
      }),
    ).rejects.toMatchObject({ code: 'validation_failed' });
    expect(updateById).not.toHaveBeenCalled();
    expect(events.emit).not.toHaveBeenCalled();
  });
});
