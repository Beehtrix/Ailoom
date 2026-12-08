# ADR-013: One policy-enforcing outbound HTTP boundary

Date: 2026-12-08

Status: Accepted

## Context

Provider URLs, crawled sources, configured tools, MCP servers, and webhooks can be controlled by
users or external systems. Direct HTTP calls from feature code would expose the deployment to
server-side request forgery, DNS rebinding, credential forwarding across redirects, unbounded
responses, and inconsistent timeout behavior.

## Decision

Route outbound HTTP through `safeFetch` with an explicit policy per use case. Parse and validate
each URL, resolve and classify every destination address, pin the connection to a validated
address, and revalidate each manually followed redirect. Enforce policy-specific schemes, ports,
host allowlists/denylists, response byte caps, content types, connection and total timeouts, and
redirect limits. Tool and MCP calls are restricted to the configured public HTTPS host with no
redirects. Feature code must not call `fetch` directly for external destinations.

## Consequences

- Network policy and error mapping are centralized and exercised against DNS rebinding, private
  address, redirect, size, and timeout cases.
- The extra DNS and connection handling is more code than ordinary `fetch`, and each integration
  must choose limits that fit its payload and latency needs.
- Private provider URLs remain an explicit operator-controlled exception; tool and MCP policies
  continue to reject private destinations.
