// SPDX-License-Identifier: AGPL-3.0-only
import { generateKeyPairSync } from 'node:crypto';

import { describe, expect, it, vi } from 'vitest';

import type { IdentityPublicJwk } from '@app/shared';

import { FixedClock } from '../../common/clock';
import type { BotEntity } from '../bots';
import { IdentityAssertionService } from './identity-assertion.service';

const NOW = new Date('2026-12-03T00:00:00.000Z');
const ISSUER = 'https://app.example.com';
const AUDIENCE = 'pk_live_support';
const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const exportedPublicJwk = publicKey.export({ format: 'jwk' });
if (typeof exportedPublicJwk.x !== 'string') throw new Error('missing Ed25519 public key');
const publicJwk: IdentityPublicJwk = {
  kty: 'OKP',
  crv: 'Ed25519',
  x: exportedPublicJwk.x,
};
const privateJwk = privateKey.export({ format: 'jwk' });

function bot(overrides: Partial<BotEntity> = {}): BotEntity {
  return {
    id: '0190b000-0000-7000-8000-000000000002',
    workspaceId: '0190b000-0000-7000-8000-000000000003',
    publicKey: AUDIENCE,
    identityIssuer: ISSUER,
    identityPublicJwk: publicJwk,
    ...overrides,
  } as BotEntity;
}

async function sign(
  overrides: Record<string, unknown> = {},
  options: {
    issuer?: string;
    audience?: string | string[];
    expirationSeconds?: number;
    assertionId?: string;
    kid?: string;
  } = {},
): Promise<string> {
  const jose = await import('jose');
  const key = await jose.importJWK(privateJwk, 'EdDSA');
  const issuedAt = Math.floor(NOW.getTime() / 1000);
  return new jose.SignJWT({ email: 'customer@example.com', ...overrides })
    .setProtectedHeader({
      alg: 'EdDSA',
      ...(options.kid === undefined ? {} : { kid: options.kid }),
    })
    .setIssuer(options.issuer ?? ISSUER)
    .setAudience(options.audience ?? [AUDIENCE, bot().workspaceId])
    .setSubject('customer-42')
    .setIssuedAt(issuedAt)
    .setExpirationTime(issuedAt + (options.expirationSeconds ?? 120))
    .setJti(options.assertionId ?? '0190b000-0000-7000-8000-000000000099')
    .sign(key);
}

function service(consumed = true) {
  const assertions = { consume: vi.fn().mockResolvedValue(consumed) };
  return {
    instance: new IdentityAssertionService(new FixedClock(NOW), assertions as never),
    assertions,
  };
}

describe('IdentityAssertionService', () => {
  it('verifies the host signature, issuer, audience, expiry and one-time id', async () => {
    const { instance, assertions } = service();
    const assertion = await sign({ name: 'Customer' });

    await expect(instance.verify(bot(), assertion)).resolves.toEqual({
      externalId: 'customer-42',
      expiresAt: new Date('2026-12-03T00:02:00.000Z'),
      verificationMethod: 'host_assertion',
      email: 'customer@example.com',
      name: 'Customer',
    });
    expect(assertions.consume).toHaveBeenCalledWith(
      bot().workspaceId,
      bot().id,
      '0190b000-0000-7000-8000-000000000099',
      new Date('2026-12-03T00:02:00.000Z'),
      NOW,
    );
  });

  it('rejects a replayed assertion id', async () => {
    const { instance } = service(false);
    await expect(instance.verify(bot(), await sign())).rejects.toMatchObject({
      code: 'unauthorized',
    });
  });

  it('rejects an assertion signed for another bot', async () => {
    const { instance, assertions } = service();
    const otherBot = bot({ publicKey: 'pk_live_other' });

    await expect(instance.verify(otherBot, await sign())).rejects.toMatchObject({
      code: 'unauthorized',
    });
    expect(assertions.consume).not.toHaveBeenCalled();
  });

  it('requires both the bot and workspace audiences', async () => {
    const { instance, assertions } = service();
    const assertion = await sign(
      {},
      { audience: [AUDIENCE, '0190b000-0000-7000-8000-000000000004'] },
    );

    await expect(instance.verify(bot(), assertion)).rejects.toMatchObject({
      code: 'unauthorized',
    });
    expect(assertions.consume).not.toHaveBeenCalled();
  });

  it('rejects a mismatched issuer and assertions with excessive lifetime', async () => {
    const { instance, assertions } = service();
    await expect(
      instance.verify(bot(), await sign({}, { issuer: 'https://attacker.example.com' })),
    ).rejects.toMatchObject({ code: 'unauthorized' });
    await expect(
      instance.verify(bot(), await sign({}, { expirationSeconds: 121 })),
    ).rejects.toMatchObject({ code: 'unauthorized' });
    expect(assertions.consume).not.toHaveBeenCalled();
  });

  it('requires a configured key id to match the signed header', async () => {
    const { instance, assertions } = service();
    const keyedBot = bot({ identityPublicJwk: { ...publicJwk, kid: 'key-1' } });

    await expect(instance.verify(keyedBot, await sign())).rejects.toMatchObject({
      code: 'unauthorized',
    });
    await expect(
      instance.verify(keyedBot, await sign({}, { kid: 'key-1' })),
    ).resolves.toMatchObject({ externalId: 'customer-42' });
    expect(assertions.consume).toHaveBeenCalledTimes(1);
  });

  it('rejects an expired assertion', async () => {
    const { instance, assertions } = service();
    const jose = await import('jose');
    const key = await jose.importJWK(privateJwk, 'EdDSA');
    const expired = await new jose.SignJWT({})
      .setProtectedHeader({ alg: 'EdDSA' })
      .setIssuer(ISSUER)
      .setAudience(AUDIENCE)
      .setSubject('customer-42')
      .setIssuedAt(Math.floor(NOW.getTime() / 1000) - 180)
      .setExpirationTime(Math.floor(NOW.getTime() / 1000) - 60)
      .setJti('0190b000-0000-7000-8000-000000000098')
      .sign(key);

    await expect(instance.verify(bot(), expired)).rejects.toMatchObject({ code: 'unauthorized' });
    expect(assertions.consume).not.toHaveBeenCalled();
  });
});
