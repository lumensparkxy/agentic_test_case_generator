# User journey audit

Ask Codex to **use `$journey-audit` to audit our user journeys and rank the findings**.
Name a particular task or prior finding ID for a narrower retest. The
[skill](../.agents/skills/journey-audit/SKILL.md) coordinates three project
[subagents](https://developers.openai.com/codex/subagents/). Their instructions
also work as checklists when delegation is unavailable. The coordinator owns
the worksheet and history. Agents inherit the session's permissions.

| Reviewer | Explore | Starting point |
| --- | --- | --- |
| [Intake](../.codex/agents/journey_intake.toml) | Home, project identity, import, context, cancellation and draft recovery | [Intake workspace](../frontend/e2e/intake-workspace.spec.js) |
| [Review](../.codex/agents/journey_review.toml) | Scenario approval and changes, repair, export identity and saved reports | [Reviewed designs](../frontend/e2e/reviewed-design-workspaces.spec.js) |
| [Access](../.codex/agents/journey_access.toml) | Keyboard and reflow, settings, empty fields and rejected connections | [Accessible navigation](../frontend/e2e/accessibility-navigation.spec.js) |

## Run locally

Use the [offline prerequisites and profile selection](codebase/TESTING.md#shared-offline-verification).
From the repository root, pick one verification run. The full command includes
the backend and the default, workspace and continuation browser builds.
`ci frontend` covers the critical subset and feature builds. A single
`check --area frontend` covers only the selected spec and profile.
Use the directory containing the printed `summary.json` as RUN below.

```bash
.venv/bin/python scripts/verify.py doctor
.venv/bin/python scripts/verify.py full --offline --workers 3
RUN=verification-results/20261230-093000-example   # replace with your run
.venv/bin/python scripts/journey_audit.py prepare "$RUN"
.venv/bin/python scripts/journey_audit.py probe "$RUN"
```

For a scoped intake retest use
`.venv/bin/python scripts/verify.py check --area frontend --profile workspace --spec e2e/intake-workspace.spec.js`
and point the probe at that run to check the actual upload after a mode switch.

The optional [intake probe](../frontend/e2e/audit-intake.mjs) uses its own
loopback Vite server, the workspace profile, synthetic files and mocked APIs.
Run it on the same UI revision. It visits Home → Projects → Inputs and captures
screenshots and `intake.json` in a fresh directory. Inspect the actual file sent
after changing modes, whether a second tab can recover a different note, and
whether an empty context has a usable action. A zero exit means evidence was
collected. A probe error is a coverage gap.

Use the [repository browser workflow](../.agents/skills/repository-qa/SKILL.md)
for the other paths. For custom exploration reuse `environment`, `settings`
and `vite` as in [the probe runner](../scripts/journey_audit.py), the Playwright
offline launch options and existing API fixtures. Scope browser sessions and
outputs to the run. Keep only synthetic evidence with no credentials, real
documents or identifying account data. Do not run live or external-target
specs. These checks cannot verify deployed configuration, real authentication,
provider quality, external integrations or a human reviewer's acceptance.

## Record observations

`prepare` preserves existing notes. Edit `$RUN/audit.json` and keep its six
coverage keys. Describe profiles, viewports, successful actions and limitations,
including blocked attempts. Leave untouched paths marked `Not explored`.
Use one entry in `findings` per distinct fault, with a stable ID and one of
those exact journey names. Merge supporting evidence across paths. Use paths
relative to RUN that point to nonempty files. Here is an illustrative entry.

```json
{
  "id": "inputs-source-switch",
  "priority": "P1",
  "journey": "Inputs",
  "title": "Parse sends a file that the chooser no longer shows",
  "steps": "In workspace Inputs, choose a synthetic file, switch to Paste text, then File upload and parse.",
  "expected": "The file to be sent is visible before parsing.",
  "actual": "The chooser is empty and the request contains the earlier file.",
  "impact": "An engineer can submit the wrong requirements.",
  "action": "Clear the selection on mode change or show the retained file.",
  "evidence": ["intake-example/intake.json", "intake-example/file-stale.png"]
}
```

| Priority | Decision rule |
| --- | --- |
| P0 | Stop immediately for a demonstrated critical exposure, widespread irreversible loss or complete outage. |
| P1 | A core task is blocked, sends unintended data or silently loses work without reliable recovery. |
| P2 | A meaningful task is impaired or misleading, with a workaround or limited reach. |
| P3 | Localized friction or clarity issue with little impact on completion. |

First verify the observation and assess impact and reach. Test tags, axe
severity, flaky checks and absent fixtures cannot establish product priority.
To close a previous finding, repeat the original conditions and put an entry
such as `{"id":"inputs-source-switch","retest":"Chooser and request agree in both profiles.","evidence":["retest.json"]}`
in `resolved`. Omission leaves an open finding awaiting retest.

```bash
.venv/bin/python scripts/journey_audit.py report "$RUN"
# Inspect journeys.md, confirm the evidence and record the reviewed run once.
.venv/bin/python scripts/journey_audit.py report "$RUN" --record
```

The report separates current observations, previous findings awaiting retest
and automation outcomes. Its exit status describes report creation. Use
`summary.json` for the verification exit code. Record runs in timestamp order
in the same checkout. Each local `verification-results/journey-history/` entry
stores the source revision and finding changes, including relative evidence
references. Retain this ignored directory and the run folders for future
audits. Deleting verification results also removes the audit memory.
No history, reports or captures are committed or uploaded by these commands.
