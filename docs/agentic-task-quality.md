# Agentic task quality reporting

The Usage → Task quality view reports durable procedure runs. The existing **Estimated
AI-resolved** conversation metric remains a separate 24-hour conversation estimate; it does not
prove that an external action succeeded.

## Metric definitions

- **Starts** counts procedure runs created in the selected UTC range. Each run belongs to the
  workspace, bot, procedure ID, and immutable procedure version recorded when it started.
- **Verified completions** counts runs whose status is `completed` and whose verification status
  is `verified`. A successful model response or a completed run without a verified action is not
  counted as verified.
- **Customer confirmed** counts verified completed runs whose final procedure response received a
  positive visitor rating. A later negative rating on that same response removes the confirmation.
- **Failures** counts failed runs or runs with failed verification. **Unknown** counts unknown
  verification or an explicit unknown outcome. **Interventions** counts handed-off runs.
- **Handoff rate** is handed-off runs divided by all starts. **Repeat contact** is a new conversation
  for the same workspace contact within seven days after a run finishes. Its denominator includes
  only runs with a complete seven-day observation window; recent runs remain out of that rate.
- **Completion time** is measured from run creation to finish for verified completions. The report
  displays median and p90. Terminal runs that existed before this migration use their prior
  `updated_at` as the best available finish timestamp.
- **Procedure cost** sums generation trace cost linked to the run. **Cost per verified completion**
  divides that total by verified completions. Action-level cost is an allocation estimate: the run's
  generation cost is divided evenly among its action attempts. Action cost is not a provider-billed
  per-action value.
- **Action outcomes** use immutable action receipts where available. Error rate is `(failed +
unknown) / known outcomes`; pending, ready, and running attempts are included in total attempts,
  but excluded from the rate denominator.
- **Simulation pass rate** combines the most recent five simulation reports for that exact procedure
  version. The row shows the combined case count so operators can judge the sample size.

## Flags and review queue

- A safety failure is any run tagged with `action_precondition_failed`, `stale_action_version`,
  `missing_action_receipt`, `procedure_control_disabled`, or `resource_owner_mismatch`, including
  the same reason recorded on a handoff event.
- Action errors are flagged at 20% or more after at least five known action outcomes. Simulation
  pass rate is flagged below 95%. Handoff or repeat-contact rate is flagged when it rises by at
  least 15 percentage points from the immediately preceding equal-length UTC range, with at least
  five observations in both ranges.
- The review queue includes failures, unknown verification, and handoffs, plus a deterministic
  10% sample of verified completions. It is for human review; an LLM judge is not treated as proof
  of action success.
- Review metadata omits transcripts, task variables, prompts, model output, tool arguments, receipt
  results, raw trace snapshots, and error text. The detail drill-down includes only receipt status
  and evidence type plus trace model, decision, token counts, cost, latency, and time. Conversation
  content is available through the existing workspace permission-gated conversation view.
- Review scores and reason codes are saved with the reviewer identity and an audit event. They do
  not change a live procedure or action.

The report is bounded to 92 days, is filtered by workspace and optional bot, and attributes action
runs and generation traces through workspace-scoped procedure run IDs. It does not include native
Shopify or Stripe integrations or additional support channels.
