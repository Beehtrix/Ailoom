// SPDX-License-Identifier: MIT
import { z } from 'zod';

import { ROLES } from './enums.js';

/** OWASP-aligned password length bounds (spec §10.1). */
export const PASSWORD_MIN = 10;
export const PASSWORD_MAX = 128;

/**
 * An email address as clients send it. Whitespace is trimmed; case is preserved for
 * display, matching happens case-insensitively (citext) in the database.
 */
export const emailSchema = z.string().trim().max(254).pipe(z.email());

/** Length rules only. The common-password and email-content checks run server-side. */
export const passwordSchema = z.string().min(PASSWORD_MIN).max(PASSWORD_MAX);

export const signupRequestSchema = z.object({
  email: emailSchema,
  password: passwordSchema,
  name: z.string().min(1).max(100).optional(),
  invitationToken: z.string().min(1).max(200).optional(),
});

/**
 * Login deliberately accepts any non-empty password: the policy governs password
 * *creation*, and an older account may still hold a password that no longer passes it.
 */
export const loginRequestSchema = z
  .object({
    email: emailSchema,
    password: z.string().min(1).max(PASSWORD_MAX),
    mfaCode: z
      .string()
      .regex(/^\d{6}$/)
      .optional(),
    recoveryCode: z.string().trim().min(8).max(64).optional(),
  })
  .refine((value) => value.mfaCode === undefined || value.recoveryCode === undefined, {
    message: 'Use either an authenticator code or a recovery code.',
    path: ['mfaCode'],
  });

export const mfaStatusSchema = z.object({ enabled: z.boolean() });
export const mfaSetupRequestSchema = z.object({
  currentPassword: z.string().min(1).max(PASSWORD_MAX),
});
export const mfaSetupResponseSchema = z.object({
  secret: z.string(),
  otpauthUri: z.string(),
  expiresAt: z.string(),
});
export const mfaCodeRequestSchema = z.object({ code: z.string().regex(/^\d{6}$/) });
export const mfaEnableResponseSchema = z.object({ recoveryCodes: z.array(z.string()).length(10) });
export const mfaDisableRequestSchema = z
  .object({
    currentPassword: z.string().min(1).max(PASSWORD_MAX),
    code: z
      .string()
      .regex(/^\d{6}$/)
      .optional(),
    recoveryCode: z.string().trim().min(8).max(64).optional(),
  })
  .refine((value) => value.code !== undefined || value.recoveryCode !== undefined, {
    message: 'An authenticator or recovery code is required.',
    path: ['code'],
  })
  .refine((value) => value.code === undefined || value.recoveryCode === undefined, {
    message: 'Use either an authenticator code or a recovery code.',
    path: ['code'],
  });

export type MfaSetupRequest = z.infer<typeof mfaSetupRequestSchema>;
export type MfaSetupResponse = z.infer<typeof mfaSetupResponseSchema>;
export type MfaDisableRequest = z.infer<typeof mfaDisableRequestSchema>;
export type MfaEnableResponse = z.infer<typeof mfaEnableResponseSchema>;
export type MfaStatus = z.infer<typeof mfaStatusSchema>;

export const membershipSummarySchema = z.object({
  workspaceId: z.string(),
  workspaceName: z.string(),
  role: z.enum(ROLES),
});

/** Account deletion re-checks the password; any stored length is accepted, as at login. */
export const deleteMeRequestSchema = z.object({
  password: z.string().min(1).max(128),
});

/** `PATCH /api/v1/auth/me`: a name change, a password change, or both. */
export const updateMeRequestSchema = z
  .object({
    name: z.string().min(1).max(100).optional(),
    currentPassword: z.string().min(1).max(PASSWORD_MAX).optional(),
    newPassword: passwordSchema.optional(),
  })
  .refine((value) => (value.newPassword === undefined) === (value.currentPassword === undefined), {
    message: 'currentPassword is required to set newPassword.',
    path: ['currentPassword'],
  });

/** `GET /api/v1/auth/me`. */
export const meResponseSchema = z.object({
  id: z.string(),
  email: z.string(),
  name: z.string().nullable(),
  emailVerified: z.boolean(),
  isInstanceAdmin: z.boolean(),
  memberships: z.array(membershipSummarySchema),
});

/** One row of `GET /api/v1/auth/sessions`. Timestamps are ISO 8601 strings. */
export const sessionSchema = z.object({
  sessionId: z.string(),
  userAgent: z.string().nullable(),
  ip: z.string().nullable(),
  lastUsedAt: z.string().nullable(),
  createdAt: z.string(),
  current: z.boolean(),
});

/** `POST /auth/verify-email` and `POST /auth/resend-verification`. */
export const emailTokenRequestSchema = z.object({ token: z.string().min(1).max(200) });

export const forgotPasswordRequestSchema = z.object({ email: emailSchema });

export const resetPasswordRequestSchema = z.object({
  token: z.string().min(1).max(200),
  password: passwordSchema,
});

export type EmailField = z.infer<typeof emailSchema>;
export type MembershipSummary = z.infer<typeof membershipSummarySchema>;
export type MeResponse = z.infer<typeof meResponseSchema>;
export type SessionDto = z.infer<typeof sessionSchema>;
export type SignupRequest = z.infer<typeof signupRequestSchema>;
export type LoginRequest = z.infer<typeof loginRequestSchema>;
export type UpdateMeRequest = z.infer<typeof updateMeRequestSchema>;
export type DeleteMeRequest = z.infer<typeof deleteMeRequestSchema>;
export type EmailTokenRequest = z.infer<typeof emailTokenRequestSchema>;
export type ForgotPasswordRequest = z.infer<typeof forgotPasswordRequestSchema>;
export type ResetPasswordRequest = z.infer<typeof resetPasswordRequestSchema>;
