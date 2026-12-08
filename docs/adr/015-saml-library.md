# ADR-015: Use Node-SAML directly for SAML service-provider flows

Date: 2026-12-08

Status: Accepted

## Context

Enterprise SAML sign-in needs maintained protocol parsing and signature validation, while AiLoom
must retain control over tenant configuration, callback routing, login policy, replay prevention,
and durable request/assertion tracking. Passport strategies would add a second authentication
abstraction to the existing NestJS identity flow.

## Decision

Use the pinned `@node-saml/node-saml` package directly from the enterprise-auth service. Configure
the IdP certificate, issuer and audience, SP callback, signed assertion and response requirements,
strict `InResponseTo` validation, replay rejection, bounded assertion age and clock skew. Back
request-ID and assertion-ID tracking with the shared SQL cache so replay checks work across API
instances. Keep OIDC separate and validate its HTTPS metadata, issuer, nonce, state, and claims in
the same enterprise-auth module.

## Consequences

- The service owns callback orchestration, SQL-backed replay protection, and the mapping from a
  validated external identity to a workspace member.
- Library upgrades require a focused SAML protocol regression pass because defaults and accepted
  XML/signature behavior are security-sensitive.
- SAML provider configuration remains tenant data and must be validated and encrypted according
  to the existing enterprise-auth settings contract.
