# Requirement import review (#294)

A project contains one combined active requirement baseline. Uploads, JIRA and
Azure DevOps are input adapters, not mutually exclusive project modes.

## Workflow

1. Choose **Import requirements** to reopen setup in a project with saved requirements.
   New projects open setup automatically. Switching source modes clears the selected
   file and keeps your pasted text. Choose a file again before parsing an upload.
   Extraction opens the pending comparison
   and collapses the source form.
2. Expand an incoming row to compare full text, inspect source evidence, or change
   the proposed decision. Exact matches preserve identity and review;
   source, semantic and wording matches are suggestions. A unique verified source
   match shows the current text and matching original IDs before selection. The
   decision control groups verified matches and keeps the other choices available.
   Correct a match, add independently, or skip. Resolve ambiguous matches before applying.
3. Select a replacement scope only when the incoming content replaces an existing
   subset. Unmatched requirements inside that scope appear in **Retiring** and
   require confirmation. Requirements outside it remain active.
4. Apply the reviewed changes. The complete baseline, immutable snapshot, revision,
   timeline and retry receipt commit in one transaction. Other project revision writers
   also validate and commit atomically so an overlapping generation cannot restore
   an older requirement baseline. Historical requirements
   and downstream artifacts are retained; downstream stages become stale.

Changed/new content needs human review. Requirement review decisions persist, so
reopening a project or importing another source preserves them. Use **Review pending
requirements** to filter the saved table, then expand a row for its status, flags,
source evidence and version history. **Review actions** contains bulk decisions and
the source mapping download. Retired requirements are available below the active
workbench and are excluded from generation.

## Contracts and persistence

Project requests to `/requirements/parse`, `/integrations/jira/import`, and
`/integrations/azure-devops/import` must include `import_mode=review` and
`base_project_revision`. File/refinement requests use multipart form fields;
integration requests use JSON. They return `RequirementImportPreview` with temporary
candidate IDs, the captured project revision, existing requirements, suggestions,
counts, warnings and an import ID. Standalone extraction without a project keeps
its previous response. Older project clients receive HTTP 409 `import_review_required`
before extraction; release API and UI together.

File extraction, feedback refinement, Jira and Azure DevOps intake save the
pending preview, completed workflow, usage and applicable consumption in one
transaction. A stale revision or failed publication preserves the baseline
and produces no extraction charge. The workbench retries an interrupted
extraction once with the same inputs and request ID. If the result is still
uncertain, a retry with the same inputs in the open workbench keeps that ID.
API callers can resend the
original request with the same `X-Request-ID` while the preview is pending at
the captured revision.
Reusing the ID with different inputs, or after applying, cancelling or
superseding the preview, returns HTTP 409.

If structural review returns invalid output after extraction, the comparison
can retain the valid draft and its source evidence after the configured retry.
The preview identifies the incomplete review and requires the normal explicit
apply and requirement review decisions.

Project routes:

- `GET /projects/{project_id}/requirement-imports`: pending previews, newest first.
- `GET /projects/{project_id}/requirement-imports/{import_id}`: saved preview.
- `POST /projects/{project_id}/requirement-imports/{import_id}/compare`: create a fresh
  comparison from the saved extraction and current project, without re-extraction.
- `POST /projects/{project_id}/requirement-imports/{import_id}/apply`: reviewed decisions,
  update scope, retirement confirmation, captured revision and idempotency key;
  returns `QaProjectDetail`.
- `DELETE /projects/{project_id}/requirement-imports/{import_id}`: cancel a pending preview.
- `PATCH /projects/{project_id}/requirements/reviews`: durable status/flag decisions.
- `GET /projects/{project_id}/requirements/{requirement_uid}/history`: historical snapshots.
- `POST /projects/{project_id}/requirement-imports/recovery`: explicit historical baseline
  plus the current replacement snapshot, staged for review.

`requirement_uid` is stable internal identity; `id` remains the project-wide display
ID. `content_version` increases for changed text. `sources` retain source/version
references and excerpts without silently changing existing sync targets. Existing
source and artifact fields remain compatible. Model-extracted IDs, approval and
version fields are not trusted as canonical identity. Files with the same name and
issues with the same key are not sufficient evidence of requirement identity.

Legacy snapshots are initialized lazily and never rewritten. Only reviewed apply
creates schema version 2, with active `requirements` and `retired_requirements`.
Snapshot history is the immutable version record. Staged comparisons and applied
snapshots retain the extraction guidance manifest. No historical snapshots are
silently merged into ordinary project loads. Comparison payloads are bounded below
Firestore's document limit; oversize batches fail without changing the baseline.

Matching compares every incoming/current chunk using the existing configured model;
responses are validated against supplied IDs. Model errors are surfaced and uncertain
candidates require manual decisions. Exact text matches remain usable without a model.
Verified document excerpts can suggest a match across versions when the source
identity and original ID agree. Changed text and conflicting matches still require
an explicit decision.
No matcher can approve, retire, publish or push requirements to an external system.

A failed apply retains the preview. Retry the same decisions with the same key.
Changed project revisions require a fresh comparison. A key reused for different
decisions fails with HTTP 409. Applying one preview makes other older previews stale.

## Recovery operation

Use the repo-local virtual environment and existing administrative Firestore credentials:

```bash
.venv/bin/python scripts/prepare_requirement_recovery.py \
  --project-id PROJECT_ID \
  --baseline-snapshot-id ORIGINAL_REQUIREMENTS_SNAPSHOT \
  --incoming-snapshot-id CURRENT_REPLACEMENT_SNAPSHOT \
  --expected-revision CURRENT_REVISION
```

The default is read-only. Add `--prepare` to save a pending comparison. Open
Requirements, choose **Review import**, inspect the proposed result, and select
**Apply reviewed changes** to commit it. Select a distinct, older baseline and
the current replacement. A changed revision requires fresh inspection.
Original baseline IDs and approvals are retained. Unrelated incoming requirements
receive new IDs and the historical snapshots remain intact.

In the opted-in local demo, preparation compares the saved snapshots using
exact text, source references and similar wording. Review unmatched rows manually.
Requests for the same snapshot pair and revision share one pending comparison.
Use `--request-id` with `--prepare` to retry a lost response with the same identity.
After explicitly cancelling the preview, use a fresh request identity to prepare
again. Existing local recovery pairs retain their receipts and deterministic
preparation when the rollout flag is off.
Outside this path, preparation uses the existing semantic matching workflow.

An Apply that matches the current Requirements leaves them unchanged.
Restoring review decisions or rebuilding the same source rows keeps their
current provider budget. A genuine change to the saved sources enters the
existing prepared-source flow after explicit scope approval.

## Original identifiers and verified document quotations

Normalized `REQ-*` IDs and internal `requirement_uid` values are distinct from
`original_requirement_ids`. Extraction and normalization preserve source claims;
the file-upload boundary verifies them before comparison or persistence. Canonical
source references retain original identifiers, the document label, parsed-text
line location, a SHA-256 content version and the exact matching quotation.
Each split child can refer to the same original identifier. Reviewed imports can
attach multiple source references without replacing earlier evidence.

Quote matching collapses whitespace only. Case, spelling and punctuation must
match; the stored excerpt is copied from the parsed source, preserving its
original whitespace. Explicit source labels such as `ROOM-101`, `FR-123` and
`RULE_20` at the start of a heading or requirement line identify the enclosing
source section. Original IDs are never inferred from generated REQ IDs. Missing
labels remain unavailable. Document identity distinguishes filenames; repeated
filenames within one batch receive upload ordinals and still require reviewed
matching on reimport.

Quotations are bounded to 8,000 characters and 32 matches per requirement.
Oversized, absent, ambiguous or unverifiable claims become unavailable with a
quality flag. No normalized requirement text substitutes for a source quotation.
File imports do not accept model-supplied external issue keys, sync destinations
or persistence identifiers as source identity.

For direct affirmative numeric intervals such as “must be from 1 to 6
inclusive,” extraction keeps the accepted range and explicitly rejected examples
with exact supporting sentences. During upload, the range check compares both
bounds in the incoming wording against the literal spans inside verified
quotations. A nearby quote with only an upper bound can still be a valid
quotation, while leaving the two-sided claim unverified. A claim with multiple
possible source spans also needs review. The comparison lists those claims and
any uncited source interval with its file, original ID when available, and
line location. These findings survive re-comparison. Existing manual matching
and approval remain separate.

Existing references default to `excerpt_verified=false`. Their metadata remains
stored, but the UI and mapping download do not present an unverified historical
excerpt or identifier as verified evidence. Reimported document evidence can be
attached through Compare/Apply; historical snapshots are not rewritten. This
verification currently covers uploaded parsed documents; external issue keys and
URLs remain distinct metadata, and an external quotation without verification
is explicitly unavailable.

The import comparison and requirement workbench share the same evidence view.
**Download source mapping (JSON)** exports `requirement_source_mapping_v1` from
the displayed requirements, including normalized/internal IDs, content versions
and source references. Unverified excerpts export as null. This mapping is not an
approval receipt or execution result; snapshot-bound test-case export audit
metadata is a separate work item.

## Validation

`backend/tests/test_requirement_imports.py` covers reconciliation, rollback, revisions,
retries, permissions, history, review persistence and recovery. Browser coverage lives
in `frontend/e2e/requirement-import-review.spec.js`, including a mobile accessibility
check. Run those checks, the full backend suite, both strict offline benchmarks,
OpenAPI/type validation and frontend build/lint/format before releasing both sides.
