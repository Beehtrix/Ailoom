// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it, vi } from 'vitest';

import { SecretBox } from '../../common/crypto';
import type { UserId } from '../../db/ids';
import { encodeBase32, matchingTotpStep, MfaService, totpCode, verifyTotp } from './mfa.service';

const secret = encodeBase32(Buffer.from('12345678901234567890'));
const userId = '00000000-0000-4000-8000-000000000001' as UserId;

describe('staff MFA TOTP', () => {
  it('matches the RFC 6238 SHA-1 test vector and a small clock-skew window', () => {
    const at = new Date(59_000);
    expect(totpCode(secret, at)).toBe('287082');
    expect(verifyTotp(secret, '287082', at)).toBe(true);
    expect(verifyTotp(secret, '287082', new Date(89_000))).toBe(true);
    expect(verifyTotp(secret, '287082', new Date(120_000))).toBe(false);
    expect(matchingTotpStep(secret, '287082', at)).toBe(1);
  });

  it('rejects malformed codes without comparing variable length buffers', () => {
    expect(verifyTotp(secret, '12345')).toBe(false);
    expect(verifyTotp(secret, 'abcdef')).toBe(false);
  });

  it('encrypts TOTP secrets at rest and rejects reuse of an accepted time step', async () => {
    const box = new SecretBox([{ version: 1, key: Buffer.alloc(32, 3) }]);
    const sealed = box.seal(secret);
    const factor = {
      totp_secret_ciphertext: sealed.ciphertext,
      totp_secret_iv: sealed.iv,
      totp_secret_tag: sealed.tag,
      totp_key_version: sealed.keyVersion,
      totp_pending_at: null,
      totp_enabled_at: new Date('2026-01-01T00:00:00Z'),
    };
    const update = vi.fn(() => Promise.resolve([{ id: userId }]));
    const ds = {
      query: vi.fn(async (sql: string) =>
        sql.includes('SELECT totp_secret') ? [factor] : update(),
      ),
    };
    const service = new MfaService(ds as never, box, {} as never, {} as never, {} as never);
    const now = new Date();
    const code = totpCode(secret, now);

    expect(await service.verifyLogin(userId, { code })).toBe(true);
    update.mockResolvedValueOnce([]);
    expect(await service.verifyLogin(userId, { code })).toBe(false);
    expect(ds.query.mock.calls[1]?.[0]).toContain('totp_last_step');
  });
});
