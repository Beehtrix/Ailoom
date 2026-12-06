---
title: Staff authentication
description: Configure staff multi-factor authentication, enterprise single sign-on, and SCIM
---

Staff can add a TOTP authenticator from **Account → Multi-factor authentication**. Enrollment
requires the current password, then a six-digit authenticator code. Each accepted time step is
stored to prevent replay. Ten recovery codes are shown once, and each code works once. Disabling
MFA revokes every active session.

Workspace administrators can configure OIDC or SAML single sign-on and SCIM provisioning. IdP
role mapping can grant `agent` or `admin`; `owner` remains controlled by AiLoom. SCIM deactivation
removes the workspace membership, blocks the federated identity until reactivation, and revokes
active sessions. Keep an owner with a separate password and MFA as the break-glass account.

See [enterprise authentication](/enterprise-auth/) for provider setup and callback details.
