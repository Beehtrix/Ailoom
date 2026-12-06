// SPDX-License-Identifier: AGPL-3.0-only
export { AccessGuard } from './access.guard';
export { AccessRepository, type AccessInfo } from './access.repository';
export { AuthModule } from './auth.module';
export { AuthService } from './auth.service';
export { UsersRepository } from './users.repository';
export { PasswordHasher } from './password-hasher';
export {
  ACCESS_COOKIE,
  clearedCookies,
  readCookie,
  REFRESH_COOKIE,
  REFRESH_COOKIE_PATH,
  sessionCookies,
  type SessionTokens,
} from './cookies';
export {
  CurrentPrincipal,
  InstanceAdminOnly,
  Public,
  RequireApiKeyScope,
  RequireRole,
  RequireVerifiedEmail,
  SessionOnly,
} from './decorators';
export type { Principal } from './principal';
export {
  AuthSessionEntity,
  REVOKED_REASONS,
  type RevokedReason,
} from './entities/auth-session.entity';
export { EmailTokenEntity } from './entities/email-token.entity';
export { UserEntity } from './entities/user.entity';
export {
  INVITATION_ACCEPTANCE,
  SIGNUP_SETTINGS,
  type InvitationAcceptance,
  type PendingInvitation,
  type SignupSettings,
} from './ports';
export { SessionsRepository, type NewSession } from './sessions.repository';
export { SessionsService, type SessionMeta } from './sessions.service';
export { TokenService, type AccessClaims } from './token.service';
export { SESSION_RETENTION_JOB } from './session-retention.job';
