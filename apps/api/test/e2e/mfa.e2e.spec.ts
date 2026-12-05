// SPDX-License-Identifier: AGPL-3.0-only
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { mfaEnableResponseSchema, mfaSetupResponseSchema } from '@app/shared';

import { totpCode } from '../../src/modules/auth/mfa.service';
import { createTestApp, type TestApp } from '../helpers/app';
import { resetDatabase } from '../helpers/db';
import { authed, createUser, loginAs, setCookies } from '../helpers/factories';

interface ErrorBody {
  error: { code: string };
}

function errorCode(body: unknown): string {
  return (body as ErrorBody).error.code;
}

let t: TestApp;
let emailSequence = 0;

function nextEmail(): string {
  emailSequence += 1;
  return `mfa-${String(emailSequence)}@example.com`;
}

function login(
  user: { email: string },
  password: string,
  factor: { mfaCode?: string; recoveryCode?: string } = {},
) {
  return t.http
    .post('/api/v1/auth/login')
    .set({ 'X-Requested-With': 'fetch', Origin: t.config.publicUrl.origin })
    .send({ email: user.email, password, ...factor });
}

describe('staff MFA endpoints', () => {
  beforeAll(async () => {
    t = await createTestApp();
  });

  afterAll(async () => {
    await t.close();
  });

  beforeEach(async () => {
    await resetDatabase(t.ds);
  });

  it('requires an authenticator or one-use recovery code after password verification', async () => {
    const { user, password } = await createUser({ ds: t.ds }, { email: nextEmail() });
    const cookies = await loginAs(t, user, password);
    const client = authed(t, cookies);
    const setup = await client.post('/api/v1/auth/mfa/setup').send({ currentPassword: password });
    expect(setup.status).toBe(201);
    const setupBody = mfaSetupResponseSchema.parse(setup.body);
    expect(setupBody.otpauthUri).toContain('otpauth://totp/');

    const factor = await t.ds.query<{ totp_secret_ciphertext: Buffer }[]>(
      'SELECT totp_secret_ciphertext FROM users WHERE id = $1',
      [user.id],
    );
    expect(factor[0]?.totp_secret_ciphertext.toString('utf8')).not.toContain(setupBody.secret);
    await expect(
      t.ds.query('UPDATE users SET totp_secret_iv = NULL WHERE id = $1', [user.id]),
    ).rejects.toMatchObject({ driverError: { code: '23514' } });

    const recoveryCodes = await client
      .post('/api/v1/auth/mfa/enable')
      .send({ code: totpCode(setupBody.secret, new Date(Date.now() - 30_000)) });
    expect(recoveryCodes.status).toBe(201);
    const recoveryBody = mfaEnableResponseSchema.parse(recoveryCodes.body);
    expect(recoveryBody.recoveryCodes).toHaveLength(10);
    const enabledAudit = await t.ds.query<{ action: string }[]>(
      'SELECT action FROM audit_log WHERE actor_user_id = $1',
      [user.id],
    );
    expect(enabledAudit.map(({ action }) => action)).toContain('auth.mfa_enabled');
    expect(await client.get('/api/v1/auth/mfa')).toMatchObject({
      status: 200,
      body: { enabled: true },
    });

    const prompt = await login(user, password);
    expect(prompt.status).toBe(401);
    expect(errorCode(prompt.body)).toBe('mfa_required');
    expect(setCookies(prompt)).toEqual([]);

    const badCode = await login(user, password, { mfaCode: '000000' });
    expect(badCode.status).toBe(401);
    expect(errorCode(badCode.body)).toBe('invalid_credentials');

    const totpLogin = await login(user, password, {
      mfaCode: totpCode(setupBody.secret),
    });
    expect(totpLogin.status).toBe(200);
    expect(setCookies(totpLogin)).toHaveLength(2);

    const recoveryCode = recoveryBody.recoveryCodes[0];
    if (recoveryCode === undefined) throw new Error('expected recovery code');
    const recoveryLogin = await login(user, password, { recoveryCode });
    expect(recoveryLogin.status).toBe(200);
    const remainingCodes = async () => {
      const rows = await t.ds.query<{ count: string }[]>(
        'SELECT count(*)::text AS count FROM auth_mfa_recovery_codes WHERE user_id = $1',
        [user.id],
      );
      return rows[0]?.count;
    };
    expect(await remainingCodes()).toBe('9');
    const reused = await login(user, password, { recoveryCode });
    expect(await remainingCodes()).toBe('9');
    expect(reused.status).toBe(401);
    expect(errorCode(reused.body)).toBe('invalid_credentials');
  });

  it('disabling MFA verifies a recovery code and revokes current sessions', async () => {
    const { user, password } = await createUser({ ds: t.ds }, { email: nextEmail() });
    const cookies = await loginAs(t, user, password);
    const client = authed(t, cookies);
    const setup = await client.post('/api/v1/auth/mfa/setup').send({ currentPassword: password });
    const setupBody = mfaSetupResponseSchema.parse(setup.body);
    const enabled = await client
      .post('/api/v1/auth/mfa/enable')
      .send({ code: totpCode(setupBody.secret, new Date(Date.now() - 30_000)) });
    const enabledBody = mfaEnableResponseSchema.parse(enabled.body);
    const recoveryCode = enabledBody.recoveryCodes[0];

    const disabled = await client
      .post('/api/v1/auth/mfa/disable')
      .send({ currentPassword: password, recoveryCode });
    expect(disabled.status).toBe(204);
    expect((await client.get('/api/v1/auth/me')).status).toBe(401);
    const disabledAudit = await t.ds.query<{ action: string }[]>(
      'SELECT action FROM audit_log WHERE actor_user_id = $1',
      [user.id],
    );
    expect(disabledAudit.map(({ action }) => action)).toContain('auth.mfa_disabled');

    const afterDisable = await login(user, password);
    expect(afterDisable.status).toBe(200);
  });
});
