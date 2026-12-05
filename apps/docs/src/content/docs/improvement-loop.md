---
title: Reviewed improvement loop
description: Review recurring support issues and trace approved changes to later outcomes.
---

The improvement loop groups unresolved questions, failed procedures, repeated handoffs, and AI
answers that visitors rated negatively. Workspace agents can inspect examples, correct a misplaced
example, rename a group, and record a review. The current grouping method uses deterministic token
overlap with a small support vocabulary; it is a review aid, not an automated diagnosis.

## Review and change gates

An agent must review a group before drafting a knowledge edit, procedure edit, or regression case.
Only workspace owners and admins can approve or reject a draft and link an approved suggestion to a
real resource. Knowledge links must belong to the same bot, procedure links must point to a
published version, and evaluation cases must belong to the same bot and workspace.

Suggestions never publish knowledge or procedures and never change visitor behavior. Use the
existing knowledge review process or procedure simulation and publication gate to make operational
changes. Regression cases are editable evaluation data and do not contact live connectors.

## Complaint to regression case

For an approved regression case, select an evaluation dataset, edit the example question, write the
expected answer, and remove personal information before saving. The case records whether it came
from negative feedback or a correction. After creation, link the case to the approved suggestion;
the API verifies that it belongs to the same workspace and bot.

## Privacy and retention

Examples are read from existing workspace conversations and are returned only to signed-in agents
with access to that workspace. Issue text is limited to 500 characters in the report. Automatic
group rows store a generic label rather than a customer question. Operator-entered labels, review
notes, and suggestion details should not contain customer personal information. Group assignments,
reviews, and suggestions are tenant-scoped and are removed by workspace deletion.

The report shows daily issue counts and the date an approved change was linked so operators can
compare later trends. A link is an audit relationship; it does not prove that the change caused a
trend to improve.
