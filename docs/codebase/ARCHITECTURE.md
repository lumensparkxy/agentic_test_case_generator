# Architecture

## 1) Architectural Style

Primary style: modular monolith with a layered backend, a React single-page
frontend, and an isolated Playwright execution runtime.

Why this classification:

- `backend/app/main.py` creates one FastAPI application and registers feature
  routers from `backend/app/routers/`.
- Routers delegate domain behavior to service modules, agent modules, adapters,
  and domain-owned Pydantic contracts in `backend/app/contracts/`.
  `backend/app/models.py` remains a compatibility facade for existing imports.
- The frontend is one Vite React app with `App.jsx` as top-level workflow
  orchestration and focused components under `frontend/src/components/`.
- Browser execution is split into a backend Python conversion/service path and
  a Node Playwright runtime under `backend/execution_runtime/`.

Primary constraints:

- User-facing workflow is human-in-the-loop: requirements are parsed/reviewed,
  context can be enriched, test cases are generated/reviewed, exports are gated,
  and execution candidates are previewed before running.
- Durable QA projects can now wrap the staged workflow so requirement, context,
  use-case, impact-analysis, test-case, execution, and report snapshots survive
  browser reloads.
- Orchestrator next actions are backed by stable specialist task contracts for
  requirements, use cases, impact, test cases, automation, execution, review,
  and reporting, with local adapters registered behind an ADK-compatible
  dispatcher boundary.
- Use-case planning is split from full test-case generation. The orchestrator
  `use_cases` specialist uses a bounded backend coordinator that shards
  requirements, merges requirement analysis and coverage plans centrally, and
  leaves project snapshot writes to the existing router/service flow. Each
  planning shard sees the full requirement catalogue for behavior ownership.
  Multi-shard runs replace shard critics with one complete-plan semantic review
  (at most 120 seconds, or the shorter configured workflow timeout) to check
  duplicate behavior and mapping across groups. Single-shard runs retain their
  in-pipeline critic. Review certificates bind the rubric, full plan, requirements
  and context; missing or failed review never establishes a semantic pass.
- Human Use Cases review is a separate durable decision from generated content.
  `POST /projects/{id}/use-cases/reviews` records an approval or requested-change
  decision against the exact current snapshot and project revision without
  modifying the immutable snapshot body.
- Large test-case generation can reuse approved requirement-analysis and
  coverage-plan artifacts. A bounded backend coordinator shards planned
  scenarios by requirement group, runs draft-only workers, remaps duplicate
  `TC-*` IDs, restores coverage-plan order, and applies one suite-level
  heuristic review before the router records billing, usage, versions, or
  project snapshots.
- Delivered Test Cases also receive an independent business-coverage assessment
  with exact source/step citation validation. Compact case/step references are
  resolved against the hash-bound input into exact public evidence, avoiding
  repeated long step text in the model output. Transient provider or transport
  failure permits one retry within a 180-second HTTP budget (at most 120 seconds
  per call, SDK retries disabled). Invalid evidence and authentication errors
  are not retried; unavailable review cannot approve a suite. Generation,
  refinement and review share actor/state and source-grounding instructions.
  Immediate delivery and project reload preserve the same score and actionable
  findings; a semantic gap blocks approval without erasing the structural score.
  Test Case traceability restores the delivered artifact's metrics rather than
  the upstream scenario plan's metrics.
  Incomplete replacement candidates preserve the existing suite and expose
  bounded candidate findings in the regeneration error for review.
- Planned scenario coverage is exact-ID first. Generated cases should preserve
  `scenario_refs` for every covered coverage-plan scenario; scenario-type
  inference remains a degraded compatibility fallback for legacy or malformed
  cases and is reported in workflow diagnostics.
- Deterministic test-case completion uses structured count diagnostics. Coverage
  completion reports missing requirements, missing must-have scenarios,
  optional/planned scenario gaps, must-have deterministic additions, optional
  deterministic additions, total additions, and a `completion_source` distinct
  from full deterministic fallback.
- Automation generation is assembled centrally from bounded component/page
  fragments. Workers may draft generated test modules only; shared project
  files, final paths, duplicate symbol handling, and case-level manual or
  unsupported diagnostics are owned by `backend/app/agents/automation_agent.py`,
  while `/automation/playwright` remains the audit and billing boundary.
- Orchestrator run records, timeline events, and checkpoints are persisted
  under QA projects so action progress, blockers, retries, produced snapshots,
  and execution links can resume after reloads or backend restarts.
- Agent output must be resilient: parsers, deterministic fallbacks, retry
  diagnostics, and heuristic quality gates protect the workflow from malformed
  model output.
- Source artifacts and credentials must not be retained in git. Generated
  execution artifacts, screenshots, exports, and client briefs are ignored.

## 2) Visual Architecture

```mermaid
flowchart LR
    user["Signed-in user"]
    browser["React/Vite frontend\nfrontend/src/App.jsx\nfrontend/src/components"]
    apiClient["API helper\nfrontend/src/services/apiClient.js"]

    app["FastAPI app\nbackend/app/main.py"]
    middleware["Request middleware\nrequest_id, trace_id,\nlogging, metrics"]
    routers["Feature routers\nprojects, requirements,\ntestcases, automation, export,\nintegrations, billing, reports"]
    auth["Auth layer\nFirebase ID token\nlegacy JWT\nGoogle credential login"]
    models["Pydantic contracts\nbackend/app/contracts\nbackend/app/models.py facade"]

    agents["Agent workflows\nADK/Gemini\nrequirements, use-case planning,\ntest generation, impact update,\nautomation"]
    services["Domain services\naudit, billing, versioning,\nproject lifecycle, orchestrator,\ngrounding, execution, reporting"]
    adapters["Provider adapters\nJIRA Cloud\nAzure DevOps"]
    petf["Plain-English test framework\nspec parser -> IR ->\nPlaywright generator"]
    runtime["Execution runtime\nbackend/execution_runtime\nnpx playwright test"]

    gemini["Gemini API"]
    firebase["Firebase Auth\nFirestore"]
    jira["JIRA Cloud API"]
    ado["Azure DevOps API"]
    artifacts["Local generated artifacts\n.execution_artifacts\n/tmp/pw_workflow_out"]
    metrics["/metrics\nPrometheus format\nconfig-gated"]

    user --> browser
    browser --> apiClient
    apiClient --> app
    app --> middleware
    middleware --> routers
    routers --> auth
    routers --> models
    routers --> agents
    routers --> services
    services --> adapters
    services --> petf
    petf --> runtime

    agents --> gemini
    auth --> firebase
    services --> firebase
    adapters --> jira
    adapters --> ado
    runtime --> artifacts
    services --> artifacts
    middleware --> metrics

    routers --> browser
```

The diagram shows the main request path and the two important side paths:
agent-backed generation through Gemini, and executable browser automation
through the plain-English framework plus the isolated Playwright runtime.

## 3) System Flow

```text
React UI -> FastAPI router -> billing/audit guard -> agent/service/adapters -> persistence repositories/Firestore/external API/local artifacts -> Pydantic response -> React UI
```

Typical generate flow:

1. The frontend sends authenticated API requests through helpers in
   `frontend/src/services/apiClient.js` and auth/session orchestration in
   `frontend/src/App.jsx`.
2. FastAPI middleware in `backend/app/main.py` attaches `X-Request-ID`, optional
   trace context, structured request logging, and HTTP metrics.
3. A router in `backend/app/routers/` resolves `AuthUser`, starts an audit
   workflow, checks billing where relevant, validates Pydantic request models,
   and delegates work.
4. Agent modules such as `backend/app/adk_client.py`,
   `backend/app/agents/analysis_agent.py`,
   `backend/app/agents/use_case_agent.py`, and
   `backend/app/agents/test_case_agent.py` orchestrate model calls, shard
   coordination, parsing, and workflow loops. Focused helper modules own
   coverage metrics, review scoring, deterministic fallback output, and
   response hydration.
5. Service modules persist audit/version/billing/integration metadata through
   repository boundaries and the shared Firestore adapter where configured, or
   return warnings/fallback behavior where the code explicitly supports missing
   Firestore.
6. The router completes audit and billing records, then returns Pydantic
   response models for the frontend to render diagnostics, coverage,
   traceability, exports, or execution results.

Project-scoped workflow flow:

```text
QA Project -> requirements snapshot -> context snapshot -> use-case snapshot -> impact-analysis snapshot -> test-case snapshot -> execution runs by environment -> report/export snapshots
```

When a request includes `project_id`, the relevant router appends an immutable
snapshot through `backend/app/services/workflow_project_service.py`. Upstream
changes mark downstream stages stale without deleting old versions, execution
runs, or report/export records. Calls without `project_id` keep the earlier
one-shot behavior.

Use Cases review decision flow:

```text
Current Use Cases snapshot + base project revision + request ID -> /projects/{id}/use-cases/reviews -> atomic decision + stage update + timeline event -> recomputed orchestrator status
```

`backend/app/services/use_case_review_service.py` validates project ownership,
the exact current snapshot, and the caller's base project revision before it
writes. One Firestore transaction persists the reviewer identity, decision,
comment, request/idempotency evidence, resulting project revision, stage
approval metadata, and deterministic timeline event. `request_changes`
requires a non-blank comment and keeps the stage unapproved so its reason is an
authorized-reader-visible orchestrator blocker. `approve` changes only the
approval state for the unchanged current content; it does not rewrite the
snapshot or mark downstream stages stale. A stale snapshot or revision returns
HTTP 409 with reload guidance and no partial writes. Repeating an identical
request identity resolves to the same decision and event instead of duplicating
audit history.

The browser keeps separate unsent comments for approval and change requests
under the reviewer, project and scenario snapshot. Changing the selection
affects only the current tab. Editing text updates the recovery copy, and
the dialog identifies restored text. A successful submission clears the
matching draft. Earlier snapshots remain available for reference only.

Scenario row drafts keep the original saved status and flags alongside the
local edit and project revision. After a revision change, the reviewer must
compare each pending edit, including hidden rows. They can reapply an edit
to an unchanged row, explicitly keep their version of a changed row, or
discard that edit. Older drafts without a baseline require an explicit
choice. Only Save reviews writes decisions. The request contains the current
revision and selected row values, excluding local comparison metadata.

Automated Use Cases quality approval remains evidence inside the immutable
snapshot payload; generation never treats it as the durable human stage
decision. `backend/app/services/orchestrator_service.py` considers Use Cases
approved only when `latest_human_review` matches the current snapshot and its
decision is `approve`, including for legacy snapshots whose raw stage flag was
previously set by machine review. Reviewer name and email are retained in the
authorized stage metadata for durable presentation, while the internal user ID
remains secondary provenance.

Impact update flow:

```text
Stale upstream requirements/use cases -> /projects/{id}/impact-analysis -> changed-item and recommendation snapshot -> /projects/{id}/impact-update/apply -> versioned test-case snapshot
```

`backend/app/agents/impact_update_agent.py` compares the current requirement
and use-case snapshots with the source snapshots that produced the existing
test-case suite. Direct traceability uses `linked_requirement_ids` and
`scenario_refs`; semantic-neighbor candidates are suggested without being
accepted by default. `backend/app/services/impact_update_service.py` applies
only accepted recommendations, preserves unchanged test-case artifact versions,
and deprecates obsolete cases instead of hard deleting them.

Orchestrator status flow:

```text
QA Project snapshots -> /projects/{id}/orchestrator/status -> deterministic stage state, blockers, and next actions
```

`backend/app/services/orchestrator_service.py` derives workflow stage health and
recommended actions from persisted project snapshots, stage staleness, approval
flags, impact-analysis payloads, and execution history. Each recommended action
includes the registered specialist contract kind, version, and implementation
metadata from `backend/app/agents/specialist_registry.py`. The status service
does not call agents or decide human approvals; those remain explicit gates
represented as blockers.

Required reviews take precedence over downstream work, including when a baseline
suite or current impact analysis exists. Pending requirements recommend Review
Requirements; after approval, current use cases awaiting human review recommend
Review Use Cases. Stale use cases follow the impact/refresh path rather than an
approval that cannot be performed. Home, Reviews and Overview use the same
recommendations and action/stage destinations, with explicit Open Requirements,
Open Use Cases and other workbench labels. Overview navigation does not execute
agents or save approvals.

With upstream reviews complete, a changed baseline recommends incremental impact
analysis (or accepted updates when analysis is current), keeping full regeneration
secondary. Analysis remains an optional action during upstream review. Apply,
generation and export approval gates remain in force. Once impact.update.apply
writes a test-case snapshot sourced from the current impact snapshot, another
incremental update is no longer recommended.

Saving requirement reviews or applying an import refreshes both project guidance
and workspace summaries. Request sequences, identity/project scopes and minimum
observed project revisions reject obsolete responses. Failed refreshes retain
saved requirements and surface a refresh error instead of showing outdated tasks.

Orchestrator run persistence flow:

```text
Action request + request ID -> orchestrator run record -> events + checkpoints -> /projects/{id}/orchestrator/runs
```

`backend/app/services/orchestrator_run_service.py` stores run records,
idempotent event records, and resumable checkpoints in project subcollections.
Run records track current action/stage, status, actor, request ID, project
revision, blockers, produced snapshot IDs, and execution run IDs. Checkpoints
link source/output snapshots, agent output references, and execution records.
The `GET /projects/{id}/orchestrator/runs` endpoint returns timeline-friendly
runs, events, and checkpoints for the frontend cockpit tracked by issue #90.

Frontend route and project hydration flow:

```text
Browser URL -> shared route parser -> global shell or project shell -> exact URL project fetch -> workflow hydration + status/runs
```

`frontend/src/app/workflowRoutes.js` is the pure routing contract for global
destinations, project destinations, legacy panel compatibility, orchestrator
stages, and orchestrator actions. `frontend/src/hooks/useBrowserNavigation.js`
owns dependency-free History API navigation and `popstate` restoration. The URL
project ID is authoritative: global pages never auto-open the locally stored
project, project deep links hydrate only their exact ID, and failed or superseded
loads clear project-derived state before rendering recovery content. Project
workflow mutations carry the originating route project and authenticated-user
generation through nested refreshes, so a delayed response cannot overwrite a
different project selected while the request was in flight.

Authenticated workspace overview flow:

```text
Authenticated session -> bounded GET /workspace/summary -> global workspace projection -> canonical project destination
```

`frontend/src/hooks/useWorkspaceSummary.js` and
`frontend/src/services/workspaceSummaryClient.js` own the single bounded
workspace-summary read. The hook aborts superseded requests and exposes stable
loading, refresh, error, and retry states. Its cache is keyed to the
authenticated subject, and returning from a project workbench refreshes the
authoritative ranking. `frontend/src/pages/HomePage.jsx`
renders the server-ranked `Continue working` item, grouped `My work`, recent
projects, and bounded run/report activity without hydrating each project.
`frontend/src/pages/ProjectsPage.jsx` filters that same bounded project list in
the browser and delegates create/open actions back to `App.jsx`. A stored
project ID records an explicit selection only; it never replaces the server's
ranking or redirects `/` away from Home. Creating a project refreshes both the
project selector and workspace summary before navigation. Create responses are
scoped to the initiating user and route, so a late response cannot repopulate
state after logout or override newer navigation. If the same user's server-side
create succeeds after navigation changes, the read models still refresh so Home
reflects the durable project without forcing a redirect. Project-list reads use
a per-session request sequence as well as the authenticated subject, so an
older response cannot overwrite a post-create list or clear its stored project.

Global activity indexes flow:

```text
Bounded recent_runs/recent_reports -> local filters -> exact server projection -> project Automation or Reports
```

`frontend/src/pages/RunsPage.jsx`, `frontend/src/pages/ReportsPage.jsx`, and
their shared activity-index components project the workspace summary into the
read-only `/runs` and `/reports` routes. The client requests at most 20 runs and
20 reports and filters only those returned rows; it does not hydrate projects,
refetch on filter changes, or recompute persisted values. Run rows preserve the
server's durable status, environment, selected/executed and
passed/failed/invalid counts, and timestamp. Report rows preserve the projected
approved, draft, or stale status, type/format, report snapshot identity,
optional evidence count, and timestamp; status always has an icon and text in
addition to color. Rows link to the owning project's canonical Automation or Reports
workbench. Both routes distinguish loading, retained-data refresh failure,
retry, source-empty, and filtered-empty states and restore predictable heading,
filter, or retry focus without introducing mutations.

Review Inbox flow:

```text
Bounded workspace work_items -> preserve server rank + deduplicate project/stage/snapshot -> actionable or informational view -> local stage/status filter -> canonical project workbench
```

`frontend/src/pages/ReviewsPage.jsx` and
`frontend/src/components/reviews/ReviewInbox.jsx` project the same
subject-scoped workspace summary into `/reviews`; they never hydrate individual
projects to build the queue. The first server-ranked item for each
`(project_id, stage, current_snapshot_id)` identity wins, so defensive frontend
deduplication cannot reorder authoritative results. Enabled pending work is the
default view. Disabled, completed, and informational states remain available in
a separate view, while stage and durable-status filters operate entirely in the
browser. Every row resolves through the shared stage/action route contract.
Returning from a project workbench refreshes the shared summary, so a durable
Use Cases decision removes or updates its Inbox item without inventing client
state. Manual refresh and retry reuse the same bounded read. A failed refresh
labels retained rows as the last available queue, and a replacement summary
normalizes filters whose stage or status no longer exists.

Use Cases workbench flow:

```text
Canonical project route -> exact current Use Cases snapshot -> grouped review artifact -> explicit human decision -> scoped project and workspace refresh
```

`frontend/src/pages/UseCaseReviewPage.jsx` and
`frontend/src/components/reviews/UseCaseReviewWorkbench.jsx` render the current
immutable Use Cases snapshot as a searchable, requirement-grouped artifact.
Machine quality review and durable human review state stay visibly distinct, and
the workbench derives its primary count from the same nested-scenario contract
as the workspace summary. `frontend/src/hooks/useUseCaseReview.js` owns the
decision lifecycle while `frontend/src/services/useCaseReviewClient.js` owns the
review transport contract. The client preserves one request ID for an exact
retry, submits the snapshot ID and base project revision, and turns structured
409 responses into an explicit reload path without discarding the reviewer's
draft. Successful decisions apply the returned orchestrator state and refresh
the exact project, project list, and workspace summary; route and authenticated
subject scoping prevents late responses from overwriting another workbench.

Frontend shell flow:

```text
Global navigation + workspace controls -> Home/Projects/Reviews/Runs/Reports/global recovery page
Global navigation + project navigation -> active project workbench
```

`frontend/src/components/layout/WorkflowNavigationDrawer.jsx` renders the
project navigation introduced for issue #120. Its semantic destinations are
Overview, Requirements, Context, Use Cases, Test Cases, Automation, and Reports;
each is a real history-compatible link whose active state comes from the URL.
The existing numeric panels remain an internal compatibility seam in
`frontend/src/App.jsx`. Template setup and generation are internal Test Cases
sections instead of competing project destinations, so the existing `Next` and
`Back` behavior remains reachable while refresh and browser history restore the
canonical workbench.

`frontend/src/components/projects/OrchestratorCockpitPanel.jsx` is a thin
route-scoped adapter for the center workspace. Its
`frontend/src/components/projects/contextualTask.js` selector filters the
server-ranked `next_actions` through the shared semantic action-to-destination
resolver and renders only a primary recommendation owned by the current
workbench. Project Overview may show the first server-ranked primary action;
unrelated workbenches and empty recommendations render no action surface.
`frontend/src/components/projects/ContextualTaskCard.jsx` presents one primary
CTA and one reason, with source-snapshot provenance, specialist diagnostics,
and rare secondary actions inside Details. Full regeneration is secondary and
requires an explicit confirmation. A local invocation lock prevents duplicate
submissions, cancel performs no mutation, and the existing suite remains
rendered until a successful generation response replaces it; failures keep the
confirmation recoverable and the current suite intact. Routing remains in
`frontend/src/app/workflowRoutes.js`, so contextual actions do not introduce a
parallel numeric-tab mapping.
Project selection, refresh, and creation live in the global workspace controls;
opening and creating a project navigates to its stable overview URL, while
clearing the selection returns to Home and removes project-derived state.
Above 900 CSS pixels, the global shell presents those controls in a 72-pixel
single-row app bar: global destinations remain left-aligned, while the compact
project selector, text-and-color health disclosure, Settings icon, and account
trigger remain right-aligned. Health details and authenticated profile actions
open as anchored popovers; profile metadata, Settings, and Sign Out no longer
consume persistent header rows. Both popovers close on Escape and restore focus
to their trigger, while account actions support arrow-key navigation.
Issue #225 removes the duplicated Project Information Rail. Orchestrator status
continues to drive contextual next-action guidance in the active workspace,
while detailed durable runs and report evidence remain available through their
dedicated global indexes; backend status and run contracts remain unchanged.
The selected Brighter Executive Cockpit visual target and QA mapping are
recorded in `docs/brighter-executive-cockpit-design-qa.md`.
The shell supports a local-only collapse preference for the left workflow
navigation. Its directional icon control preserves the same tab and
orchestrator data contracts while changing only presentation density. In the
collapsed desktop state, each destination renders only its primary workflow
icon; the separate status token remains available in the expanded and opened
compact states. The collapsed link's accessible name and hover text continue to
include both destination and status.

`frontend/src/components/workflow/StatusBadge.jsx` is the shared visual and
semantic state primitive for project and workflow status. It normalizes active,
complete, pending, blocked, attention, running, and failed variants into an icon
plus text token, so state does not depend on color alone. Ordinary status and
navigation labels use bounded ellipsis rather than arbitrary mid-word breaking.
The route-current project destination alone owns the active treatment and
`aria-current="page"`; completion, blockers, and attention remain secondary
state metadata.

The responsive shell separates durable desktop density preferences from
temporary compact disclosure state. At 900 CSS pixels and below,
`useWorkflowShellLayoutState.js` starts project navigation closed without
overwriting the stored desktop collapse preference. `GlobalAppShell.jsx` and
`WorkflowNavigationDrawer.jsx` expose named native-button disclosures, close on
route selection or Escape, and restore focus to their trigger after an Escape
close. The global workspace disclosure expands the app-bar controls into a
single-column panel with visible Settings and account labels, and nested project,
health, or account Escape handling does not close the parent panel. This puts the
route heading and contextual CTA before a full navigation stack at mobile and
tablet sizes. Desktop uses a two-column navigation-plus-main layout so the active
workbench receives the full remaining width.

The app shell owns cross-route accessibility behavior. A global skip link is
the first keyboard destination on an initial document load and targets the one
active `#main-content` region. Initial loads preserve the browser's document
entry focus; client-side route changes and Back/Forward navigation focus the
new destination main after project hydration completes. Reused project mains
carry a route-specific accessible name and are deliberately refocused so
Back/Forward announces the changed workbench. One persistent polite, atomic
status region announces non-blocking application updates that do not already
have a local live-region owner; completed execution, impact, export, and review
results retain their local owner, while blocking Automation failures render a
local assertive alert. The project chooser moves
focus into its selected or first control and restores its trigger on Escape;
when nested inside compact workspace controls, Escape closes only the chooser.
The protected Home-first browser gate exercises these semantics and runs
serious/critical WCAG A/AA Axe scans without rule or selector exclusions.

Document-level horizontal scrolling is not a responsive escape hatch. Layout
and ordinary labels must reflow inside the viewport. Intrinsically
two-dimensional requirements, generated-case, traceability, automation,
execution, change-impact, JIRA, and Azure DevOps tables may scroll within their
own focusable `role="region"` containers, each with an accessible label. Result
tabs wrap rather than creating another horizontal scroller.

Review and evidence-backed reporting flow:

```text
Approved test-case or execution evidence -> review action -> export/report snapshot with source snapshot IDs and execution run IDs -> stale report regeneration when upstream evidence changes
```

Report generation reuses the export endpoints in `backend/app/routers/export.py`
for CSV, Excel, and JSON outputs. When export requests include `project_id`, the
router loads the current QA project and writes a `reports` snapshot that records
`evidence.source_snapshot_ids`, `evidence.execution_run_ids`, and evidence refs
for each source project snapshot or execution run. The orchestrator exposes
review/report actions after approved test-case evidence and after execution; if
a downstream project change marks the `reports` stage stale, report regeneration
becomes the primary recommended action. The project workspace renders the latest
report status and evidence IDs so the audit trail is visible after reload.

Successful CSV, Excel and JSON downloads expose the verified file
classification in `X-Export-Delivery-Kind` (`draft`, `approved` or
`reviewed_design`). For project exports, `X-Export-Source-Revision` records the
revision used to produce the file, before report publication advances the
project revision. `X-Export-Report-ID` identifies the exact saved report.
Retries return the original classification, source revision and report ID.

For `GET /projects/{project_id}/reports/{report_id}`, `project_revision` records
publication of that report. The optional `evidence.source_project_revision`
comes from the verified export audit. The project’s `current_revision` can
advance independently. The saved report view labels all three and shows
“Not recorded” when the source revision is unavailable.

Next-version execution flow:

```text
Approved test-case snapshot -> /automation/execution/preview for target environment -> executable candidates
selected candidates -> /automation/execution/run -> YAML spec -> IR JSON -> Playwright TS spec -> npx playwright test -> environment run history and report artifacts
```

The conversion and run path is implemented by
`backend/app/services/execution_service.py` and
`backend/plain_english_test_framework/`, with Node runtime configuration in
`backend/execution_runtime/playwright.config.ts`.

Home and Runs link to project Reports with the exact run record selected in
`?run=<run_record_id>`. The owner-only
`GET /projects/{project_id}/execution-runs/{run_record_id}` lookup returns the
recorded target, result and source suite, with case outcomes from the bound
execution snapshot. Reports can show a saved assertion after a newer preview
or after local runtime files have been removed. Older runs with missing or
unmatched snapshot details keep their saved summary. The selected-run view
keeps current-suite export on the ordinary Reports route. The endpoint reads
project data and does not serve runtime files.

Large execution result lists are stored as compressed parts under their
execution snapshot. Parts, the snapshot, its findings and the project revision
share a Firestore transaction. Reads verify the complete part set and checksum
before restoring ordered case results. Small runs retain their inline format.
Above 384 KiB of encoded case results, the writer stores compressed parts of
at most 256 KiB each. A projection over 4 MiB encoded or 2 MiB compressed uses
a shared 2 MiB text budget for saved diagnostics and marks abbreviated
messages. Case identities, outcomes and artifact references remain intact.
The run response and local Playwright artifacts retain their original output.

Project Run requests with an explicit URL-safe `X-Request-ID` claim that
identity once before launching Playwright. The claim binds the submitted
revision, suite, target and selection. Its completed receipt is committed with
the execution snapshot and run record. Replays return HTTP 409 with either
the existing receipt or an input conflict. The owner can read the receipt at
`GET /projects/{project_id}/execution-requests/{request_id}`.
Automation keeps an unresolved identity in tab session storage. A status check
can recover the exact Reports link after a dropped response or reload.
An unconfirmed outcome requires acknowledgment and a fresh preview before
another run. The original request identity remains single-use.

The selected browser origin governs both preview and launch. Relative
navigation resolves against the selected target. An absolute URL authored
against the approved saved application context is rebased by origin, with
its path, query and fragment preserved. Exact URL assertions use the same
binding. An unverified origin or a URL with inline credentials makes the
candidate unavailable for execution. The saved suite remains unchanged.

Generated portal specs check the selected origin before browser steps and
classify an escaped top-level navigation as
`execution.target_origin_mismatch`. They block direct off-origin navigation
requests and detect redirect escapes before later case actions. The guard
is scoped to browser navigation, so subresources and network activity that
occurs while the browser follows a redirect have separate boundaries.

Execution preview has one count/list invariant for the `executable`, `manual`,
`unsupported`, and `invalid` buckets: every `summary` count equals the length of
its matching candidate collection. `ExecutionPreviewResponse` derives the
summary at the Pydantic boundary instead of trusting a second producer, and the
execution service assigns deterministic unique candidate IDs when duplicate or
slug-colliding source IDs would otherwise overwrite specs or run results. A
renamed executable candidate receives the same unique ID in its generated spec,
and one preview warning explains that collision handling occurred.

Live responses expose the four candidate arrays at the response root. Durable
project preview snapshots retain reduced candidates under `candidates`, together
with `candidate_counts` and `summary`. The frontend normalization boundary in
`frontend/src/components/automation/automationPreview.js` accepts either shape,
validates candidate identity and bucket status, blocks ambiguous candidate-ID
collisions, and recomputes visible counts from the surviving arrays. Repeated
source test-case IDs remain valid when their execution candidate IDs are unique,
because candidate ID is the selection and request identity. A malformed or
legacy payload therefore cannot display a stale count as current truth.
Inconsistent, legacy, and persisted previews remain inspectable with a
recoverable consistency message but require a fresh live preview before
execution.

Candidate selection is stored by unique execution candidate ID. The visible Run
count and the run request are both derived by intersecting selected IDs with the
current normalized executable array; zero selected executable candidates disable
Run and emit no execution request. Changing the target environment/base URL,
replacing the test-case suite, changing projects, or starting a new preview
clears the prior preview, run result, and selection together.
Monotonic preview and run request generations prevent late responses from
restoring candidate data after a newer request or execution-state reset.
Contextual Execute creates a fresh reviewable preview when none is actionable;
it never previews and runs candidates in the same interaction. Preview and run
responses must also pass shape validation before they can update workflow state.

When execution requests include `project_id`, `backend/app/routers/automation.py`
records the target environment, optional target base URL, selected candidate IDs
in the legacy-named `selected_test_case_ids` transport field, and source
test-case snapshot ID. `workflow_project_service.py` stores
environment-specific execution records in the project `execution_runs`
subcollection, so staging, production-like, and other named runs remain visible
without overwriting each other. Failed execution records update execution/review
signals through orchestrator status but do not mutate requirement, use-case, or
test-case snapshots automatically.

## 4) Layer/Module Responsibilities

| Layer or module | Owns | Must not own | Evidence |
|-----------------|------|--------------|----------|
| FastAPI app | App construction, middleware, CORS, router registration, health, metrics | Feature endpoint logic beyond global middleware | `backend/app/main.py` |
| Routers | HTTP contracts, auth dependencies, audit lifecycle calls, billing access calls, endpoint-level errors | Provider HTTP implementation or model prompt design | `backend/app/routers/*.py` |
| Models | Pydantic request/response/data contracts grouped by domain with a compatibility facade | Runtime business behavior | `backend/app/contracts/*.py`, `backend/app/models.py` |
| Agents | Requirement extraction, analysis, bounded use-case planning, bounded test-case shard coordination, bounded automation fragment assembly, specialist task contracts/registry, impact recommendation logic, review/refinement loops, deterministic fallback generation, coverage metrics, response hydration, automation POM generation | HTTP transport, UI rendering, billing, persistence, or project snapshot writes | `backend/app/adk_client.py`, `backend/app/agents/*.py` |
| Services | Billing, audit, versioning, project lifecycle, orchestrator decisions, orchestrator run persistence, impact update apply, reporting, persistence repository boundaries, execution conversion/run, context grounding | Route decorators or React state | `backend/app/services/*.py` |
| Adapters | JIRA and Azure DevOps remote API calls and provider-specific normalization | Cross-provider workflow policy | `backend/app/adapters/*.py` |
| Auth | Firebase token verification, legacy JWT decoding, Google credential login, role/admin checks | Billing, generation, or integration sync logic | `backend/app/auth/*.py` |
| Observability | JSON logging, request context, metrics rendering, optional tracing | Business decisions | `backend/app/observability/*.py` |
| Plain-English framework | Spec parsing, secret detection, environment/data resolution, schema-valid IR generation, Playwright spec generation, local runner | User auth, billing, external integrations | `backend/plain_english_test_framework/*.py` |
| React app | Top-level workflow composition, URL-authoritative route/project hydration, auth session orchestration, domain workflow hooks, component props, API actions | Backend persistence or agent logic | `frontend/src/App.jsx`, `frontend/src/app/`, `frontend/src/hooks/`, `frontend/src/components/` |
| Frontend styles | Shared design tokens, base rules, layout styles, and feature-owned selectors imported through one cascade entry point | React state, backend contracts, or visual redesign outside the owning feature | `frontend/src/styles/index.css`, `frontend/src/styles/*.css` |

## 5) Reused Patterns

| Pattern | Where found | Why it exists |
|---------|-------------|---------------|
| FastAPI dependency auth | `Depends(get_current_user)` in routers | Keeps protected endpoint identity resolution consistent |
| Pydantic boundary models | `backend/app/contracts/*.py`, `backend/app/models.py` facade | Keeps backend API, integration, billing, execution, and export payloads explicit while reducing cross-domain contract churn |
| Workflow audit lifecycle | `start_workflow_run()`, `complete_workflow_run()`, `record_usage_event()` | Links operations to request IDs, users, billing, reports, and trace metadata |
| Persistence repository boundary | `audit_repository.py`, `billing_repository.py`, `usage_event_repository.py`, `firestore_repository.py` | Keeps routers and agents insulated from Firestore-specific client setup and gives PostgreSQL adapters a defined insertion point |
| Durable project aggregate | `projects.py`, `workflow_project_service.py`, project contracts in `contracts/projects.py` | Gives users a resumable QA workspace while preserving legacy unscoped calls |
| Auditable Use Cases review decision | `use_case_review_service.py`, review contracts in `contracts/use_case_reviews.py`, and the project router | Applies ownership and optimistic-concurrency guards, stores human decision provenance atomically, preserves snapshot immutability, and recomputes orchestrator state |
| Orchestrator decision model | `orchestrator_service.py`, orchestrator contracts in `contracts/orchestrator.py` | Derives deterministic next actions and blockers from durable project snapshots |
| Orchestrator run persistence | `orchestrator_run_service.py`, orchestrator run/checkpoint/event contracts in `contracts/orchestrator.py` | Keeps action progress, retries, blockers, produced snapshots, and execution links resumable across reloads and backend restarts |
| Specialist agent task registry | `specialist_contracts.py`, `specialist_registry.py` | Gives orchestrator actions stable typed task envelopes/results and lets local or future ADK adapters plug in behind the same contract |
| Use-case stage coordinator | `use_case_agent.py`, `test_case_coverage.py`, `analysis_agent.py` | Lets the orchestrator generate requirement analysis and scenario coverage plans without producing/discarding full test cases, while keeping merge validation deterministic |
| Test-case shard coordinator | `test_case_agent.py`, `test_case_coverage.py`, `test_case_fallback.py`, `test_case_review.py`, `test_case_hydration.py` | Reuses approved coverage plans for large suites, bounds parallel workers, merges draft cases centrally, enforces exact `scenario_refs` before heuristic coverage fallback, and keeps final approval at the whole-suite boundary |
| Automation fragment coordinator | `automation_agent.py` | Splits large approved suites by component/page group, assembles shared Playwright project files centrally, dedupes fragment names and symbols, and reports every case as generated, manual, unsupported, or fallback |
| Automation preview invariant | `contracts/execution.py`, `execution_service.py`, `automationPreview.js`, `AutomationPanel.jsx`, execution state in `App.jsx` | Keeps summary counts, rendered buckets, selected candidate IDs, Run availability, and live/persisted hydration derived from one validated candidate classification |
| Impact update snapshotting | `impact_update_agent.py`, `impact_update_service.py`, `versioning_service.py` | Lets changed requirement/use-case slices update the current suite without regenerating unchanged coverage |
| Deterministic fallback | Requirement/test-case agents and automation agent | Keeps workflow usable when model output is malformed, unavailable, or incomplete |
| Safe artifact fetch | `artifact_fetcher.py` plus `context_grounding.py` | Blocks unsafe or unsupported public URLs and returns partial enrichment warnings instead of crashing |
| Provider adapter plus service | JIRA and Azure DevOps adapter/service pairs plus shared credential crypto helper | Separates remote API mechanics, credential storage/rotation, and import/sync workflow policy |
| Local fake/patch tests | `backend/tests/test_*` | Keeps tests independent from real Firestore, JIRA, Azure DevOps, Firebase, and model calls |
| Generated artifact isolation | `.execution_artifacts/`, `client_submission/`, runtime artifact directories | Prevents local outputs, traces, screenshots, and exports from becoming source |

## 6) Known Architectural Risks

- Test-case generation is now split across focused backend helper modules:
  orchestration and prompt builders remain in
  `backend/app/agents/test_case_agent.py`, coverage helpers live in
  `backend/app/agents/test_case_coverage.py`, review helpers live in
  `backend/app/agents/test_case_review.py`, deterministic fallback helpers live
  in `backend/app/agents/test_case_fallback.py`, and response hydration helpers
  live in `backend/app/agents/test_case_hydration.py`. `frontend/src/App.jsx`
  is still the top-level workflow composer, but workflow state is now split into
  domain hooks under `frontend/src/hooks/`, and feature styles are split under
  `frontend/src/styles/` behind `frontend/src/styles/index.css`. Future changes
  should continue moving cohesive behavior and selectors behind those ownership
  boundaries.
- Pydantic contracts now live in domain modules under `backend/app/contracts/`,
  with `backend/app/models.py` kept as a compatibility facade. New contract
  changes should use the closest domain module and continue to run OpenAPI
  export plus generated frontend API contract checks.
- `docs/production-auth-policy-decision.md` accepts Firebase ID tokens as the
  production protected-endpoint token type. Backend-issued JWTs and
  `/auth/google/login` are isolated to local/test compatibility mode through
  `AUTH_TOKEN_MODE=firebase-or-backend-jwt`; production uses
  `AUTH_TOKEN_MODE=firebase-only`.
- Firestore is the current durable service path for audit, versioning, billing,
  integration mappings, QA project snapshots, Use Cases review decisions,
  orchestrator run/event/checkpoint records, and reports.
  `docs/persistence-target-decision.md`
  accepts a staged approach: keep Firestore as the transitional runtime store
  and target PostgreSQL for compliance-grade audit, billing, reporting, and
  versioned artifacts. Repository boundaries now isolate audit writes,
  reporting usage-event reads, billing repository access, and Firestore
  collection lookup. Audit dead letters can also be mirrored to an optional
  Firestore sink for compliance deployments. PostgreSQL schema, adapter, and
  migration work remain future implementation stories.
- The authenticated workspace read model is exposed through
  `GET /workspace/summary`. `workspace_summary_service.py` reuses the existing
  orchestrator decision policy, while `workflow_project_service.py` loads a
  hard-limited owner/status projection, direct current snapshots, and bounded
  execution history. The path fails closed when its required Firestore index is
  unavailable; it never falls back to the legacy unbounded project scan. The
  three query indexes are versioned in `firestore.indexes.json`, validated by
  `backend/tests/test_firestore_index_manifest.py`, and deployed additively by
  `scripts/deploy_firestore_indexes.py` before the Cloud Run release described
  in `docs/home-workspace-production-rollout.md`.
- The execution runtime shells out to `npx playwright test`. Each execution run
  compiles selected executable candidates into shared run-local specs, invokes
  Playwright once, and maps the consolidated JSON report back to per-case
  results through generated `caseId` annotations. The artifact root, runtime
  cwd, browser channel, and generated paths need careful configuration in every
  deployment environment.

## 7) Evidence

- `backend/app/main.py`
- `backend/app/contracts/`
- `backend/app/models.py`
- `backend/app/routers/requirements.py`
- `backend/app/routers/projects.py`
- `backend/app/routers/testcases.py`
- `backend/app/routers/automation.py`
- `backend/app/agents/impact_update_agent.py`
- `backend/app/agents/specialist_contracts.py`
- `backend/app/agents/specialist_registry.py`
- `backend/app/agents/test_case_agent.py`
- `backend/app/agents/test_case_coverage.py`
- `backend/app/agents/test_case_review.py`
- `backend/app/agents/test_case_fallback.py`
- `backend/app/agents/test_case_hydration.py`
- `backend/app/services/impact_update_service.py`
- `backend/app/services/orchestrator_service.py`
- `backend/app/services/execution_service.py`
- `backend/plain_english_test_framework/compiler.py`
- `backend/plain_english_test_framework/local_runner.py`
- `backend/app/services/artifact_fetcher.py`
- `backend/app/services/context_grounding.py`
- `docs/artifact-fetching-threat-model.md`
- `backend/app/services/audit_service.py`
- `backend/app/services/audit_repository.py`
- `backend/app/services/firestore_repository.py`
- `backend/app/services/usage_event_repository.py`
- `backend/app/services/workflow_project_service.py`
- `backend/app/services/billing_service.py`
- `frontend/src/App.jsx`
- `frontend/src/components/`
- `frontend/src/styles/`
- `frontend/src/services/apiClient.js`
- `backend/execution_runtime/playwright.config.ts`
