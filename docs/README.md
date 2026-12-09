# Maintainer documentation

Use these documents for the current product state. Operator guides under
[`apps/docs/src/content/docs`](../apps/docs/src/content/docs/) explain setup and feature behavior;
the repository root documentation records the architecture, decisions, release evidence, and open
work.

## Current references

- [Product and architecture overview](project-overview-v0.2.0.md): shipped scope, runtime topology,
  key flows, security boundaries, and maintainer reading path.
- [Roadmap and open-work snapshot](roadmap-v0.2.0.md): shipped themes, all 31 issues open on
  2026-12-09, security follow-ups, and longer-term product directions. GitHub Issues remain the live
  source of status.
- [Architecture decision records](adr/README.md): index of the 15 accepted decisions and the
  template for future records.
- [Security and release review](security-review-v0.2.0.md): checks actually run for v0.2.0, findings,
  and remaining limits.

## Historical design references

- [Original product and technical specification](spec.md) and
  [original architecture baseline](architecture.md) preserve the initial design and phase plan.
  Their phase tables are not the current feature inventory or delivery plan.
- [Agentic support roadmap proposal](superpowers/plans/2026-12-03-agentic-support-roadmap.md)
  preserves the original target contract and implementation decomposition.

For contribution workflow and review expectations, start with [`CONTRIBUTING.md`](../CONTRIBUTING.md).
