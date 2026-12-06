# Staff multi-factor authentication

Staff can add a TOTP authenticator from **Account → Multi-factor authentication**. Enrollment
requires the current password, then a six-digit authenticator code. The pending setup expires
after ten minutes. The setup key is shown once so it can be entered into an authenticator app.

After enrollment, password login requires a current TOTP code. Each accepted time step is stored
to prevent replay. Ten high-entropy recovery codes are shown once; each is single-use. Store them
in a password manager. A recovery code can also be used with the current password to disable MFA.
Disabling MFA revokes every active session, including the current one.

TOTP secrets are encrypted with the configured `ENCRYPTION_KEYS` key ring. Retain every key
version still referenced by stored secrets during key rotation, and follow the normal encrypted
database backup and restore procedure. MFA enrollment and removal append `auth.mfa_enabled` and
`auth.mfa_disabled` audit records. Recovery-code values and authenticator secrets are never
written to the audit log.

MFA enrollment is user controlled and optional. Workspace administrators can configure OIDC or
SAML sign-in and SCIM provisioning. Local MFA users must satisfy MFA at the identity provider;
OIDC tokens must include a signed `amr` claim containing `mfa`, `otp`, or `webauthn`. SAML MFA
enforcement must be configured and verified at the identity provider. See
[enterprise authentication](../../apps/docs/src/content/docs/enterprise-auth.md) for setup,
break-glass access, role mapping, deprovisioning, and callback details.
