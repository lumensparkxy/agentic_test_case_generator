---
name: journey-audit
description: Audit Test Engineer Agent user journeys in the browser, investigate recovery and accessibility, compare prior observations and prioritize evidenced findings. Use for journey audits or retests. Route ordinary single-flow debugging to repository-qa.
---

# Audit user journeys

Own the report and local history. Honor the requested scope. For a broad audit,
cover Home through delivery, including a failure and a recovery on each path.
Audit only. Keep findings local unless the user asks for a separate action.
Use the [audit commands and worksheet](../../../docs/journey-audit.md).

1. Identify the revision and feature profiles. Run `scripts/verify.py doctor`
   with the repository Python. Use `full --offline` for broad coverage or
   reuse a matching run. For a scoped retest use the relevant `check` command.
   Keep the summary even after a failure. Run `journey_audit.py prepare`
   against its directory and read the previous observations before triage.
2. Delegate independent paths in parallel when available. Give each reviewer
   the scope, build, evidence directory and relevant retests. Have only one
   owner per path. Use these [project agents](../../../.codex/agents/) or
   read their instructions and perform the same checks serially.
   - `journey_intake` covers Home, project selection, imports, context and recovery.
   - `journey_review` covers scenario decisions, test repair, delivery and reports.
   - `journey_access` covers keyboard, reflow, Settings and integration failures.
3. Use [repository-qa](../repository-qa/SKILL.md) and the isolated offline
   settings in the guide. Use synthetic accounts, files and APIs only. Preserve
   user sessions and application code. Record the path, viewport, profile,
   fixture and actual interaction. Capture a screenshot for layout claims and
   inspect submitted values or persisted state for correctness claims. Never
   treat a fixture limitation, failed spec or axe result alone as a product bug.
4. Recheck observations against the intended workflow. Merge duplicates under
   one stable ID. Rank by impact, reach and available workaround using the guide.
   Keep blockers, inconclusive results and untested paths visible in coverage.
   Only an explicit successful retest of the same behavior can resolve an ID.
5. Fill the worksheet, preview `report`, check links and remove sensitive data.
   Record the reviewed result once with `report --record`. Return a ranked
   list, evidence links, first recommended fix and scope limits. Distinguish
   automated passes from what was explored. Never change global memory.
