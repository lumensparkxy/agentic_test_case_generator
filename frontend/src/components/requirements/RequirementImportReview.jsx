import { Fragment, useEffect, useId, useRef, useState } from "react";
import { Button, Checkbox, Select } from "../ui/controls";
import { Alert, Badge, Disclosure } from "../ui/surfaces";
import { CollectionState, Table, TableScroll } from "../ui/collections";
import ReviewRowToggle from "../reviews/ReviewRowToggle";
import RequirementSourceEvidence from "./RequirementSourceEvidence";
import useReviewDraft from "../../hooks/useReviewDraft";

const labels = {
	new: "New",
	updated: "Updated",
	unchanged: "Unchanged",
	needs_decision: "Needs decision",
	skipped: "Skipped",
	retiring: "Retiring",
};
const evidenceLabels = {
	unverified_range: "Range absent from the incoming quotation",
	ambiguous_range: "Range match is ambiguous",
	uncovered_range: "Source range missing from verified extraction",
};
const normalize = (value) => value.trim().replace(/\s+/g, " ");
const requirementOption = (requirement) => (
	<option key={requirement.requirement_uid} value={requirement.requirement_uid}>
		{requirement.id} — {requirement.text}
	</option>
);

// Match requirement_reconciliation.reference_key. A new import ID or label
// alone does not add evidence to an unchanged requirement.
function referenceKey(source) {
	return JSON.stringify([
		source.source_id,
		source.source_version,
		source.original_requirement_ids ?? [],
		source.source_section ?? null,
		source.excerpt ?? "",
		source.excerpt_verified ?? false,
	]);
}

const defaultActions = { unchanged: "keep", updated: "update", new: "add" };

// The server can renumber candidates and source imports on each comparison.
function matchKey({ requirement: r }) {
	return JSON.stringify([
		r.id,
		r.text,
		r.requirement_uid,
		r.source_system,
		r.source_issue_key,
		r.source_path,
		r.source_section,
		r.source_excerpt,
		r.source_issue_updated_at,
		r.original_requirement_ids,
		r.sources?.map(referenceKey).sort(),
	]);
}

function uniqueCandidates(rows) {
	const unique = new Map();
	for (const row of rows) {
		const key = matchKey(row);
		unique.set(key, unique.has(key) ? null : row);
	}
	return unique;
}

function initialReview(preview, previous, choices) {
	const decisions = {};
	const sameSource = previous && previous.source_name === preview.source_name && previous.operation === preview.operation;
	const prior = sameSource && uniqueCandidates(previous.candidates);
	const incoming = sameSource && uniqueCandidates(preview.candidates);
	for (const row of preview.candidates) {
		const id = row.candidate_id;
		const target = row.target_requirement_uid || null;
		let action = defaultActions[row.classification] || "";
		if (previous) {
			const key = matchKey(row);
			const old = sameSource && incoming.get(key) && prior.get(key);
			const choice = old && choices[old.candidate_id];
			if (!choice || (old.target_requirement_uid || null) !== target || old.classification !== row.classification) {
				action = "";
			} else if (choice.action === "skip") action = "skip";
			else if (choice.action !== action || choice.target_requirement_uid !== target) action = "";
		}
		decisions[id] = { candidate_id: id, action, target_requirement_uid: action && action !== "skip" ? target : null };
	}
	// Retirement scope and confirmation must be selected again against the new baseline.
	return { scope: [], decisions, renewed: Boolean(previous) };
}

function importEffect({ preview, current, decisions, counts, retiring, stale }) {
	if (stale) return { description: "Compare again before applying." };
	if (counts.needs_decision)
		return {
			description: `${counts.needs_decision} ${counts.needs_decision === 1 ? "requirement needs" : "requirements need"} a decision.`,
		};
	const changes = `Add ${counts.new || 0} · Update ${counts.updated || 0} · Retire ${retiring.length}`;
	// Recovery compares against an earlier snapshot instead of today's baseline.
	if (preview.recovery_snapshot_ids.length || preview.operation === "requirements.recovery")
		return { description: `Compared with the saved baseline · ${changes}` };
	if (counts.new || counts.updated || retiring.length) return { description: changes };
	let unknown = false;
	for (const { candidate_id, requirement } of preview.candidates) {
		const choice = decisions[candidate_id];
		if (choice.action === "skip") continue;
		const saved = current.get(choice.target_requirement_uid)?.sources;
		if (!requirement.sources?.length || !saved) {
			// Some connectors leave source creation to the server.
			unknown = true;
			continue;
		}
		const known = new Set(saved.map(referenceKey));
		if (requirement.sources.some((source) => !known.has(referenceKey(source))))
			return {
				label: "Save source evidence",
				description:
					"No requirement changes. Saving adds source evidence in a new revision, keeps approvals and marks dependent work stale.",
			};
	}
	if (unknown)
		return {
			description:
				"No requirement changes. Applying saves a new revision with any new source evidence and marks dependent work stale. Cancel to keep the current revision.",
		};
	return {
		finishOnly: true,
		description: "No requirement or source changes. Finish to close this import and keep the current revision and approvals.",
	};
}

export default function RequirementImportReview({ preview, initialDraft, identity, revision, busy, error, stalePreview, onAction }) {
	const heading = useRef(null);
	const actionBar = useRef(null);
	const filterControl = useRef(null);
	const detailId = useId();
	const effectId = useId();
	const evidenceId = useId();
	const evidenceFindings = preview.source_evidence_findings || [];
	const [openCandidate, setOpenCandidate] = useState(null);
	const [filter, setFilter] = useState("all");
	const [confirm, setConfirm] = useState(false);
	const draft = useReviewDraft({
		identity,
		projectId: preview.project_id,
		snapshotId: `${preview.import_id}:${preview.base_project_revision}`,
		name: "source-comparison",
		initialValue: initialDraft ?? initialReview(preview),
	});
	const savedComparison = useRef(null);
	useEffect(() => {
		if (identity && initialDraft && draft.value === initialDraft && savedComparison.current !== initialDraft) {
			savedComparison.current = initialDraft;
			draft.setValue(initialDraft);
		}
	}, [identity, initialDraft, draft]);
	const { scope, decisions } = draft.value;
	const finish = async (action, payload) => {
		if (await onAction(action, payload)) draft.clear();
	};
	const setScope = (update) =>
		draft.setValue((current) => ({ ...current, scope: typeof update === "function" ? update(current.scope) : update }));
	const setDecisions = (update) => draft.setValue((current) => ({ ...current, decisions: update(current.decisions) }));
	useEffect(() => {
		heading.current?.focus({ preventScroll: true });
		heading.current?.scrollIntoView({ block: "nearest" });
	}, []);
	const current = new Map(preview.current_requirements.map((r) => [r.requirement_uid, r]));
	const targets = Object.values(decisions)
		.map((d) => d.target_requirement_uid)
		.filter(Boolean);
	const duplicateTargets = new Set(targets.filter((uid, index) => targets.indexOf(uid) !== index));
	const retiring = preview.current_requirements.filter((r) => scope.includes(r.requirement_uid) && !targets.includes(r.requirement_uid));
	const kindOf = (candidate) => {
		const d = decisions[candidate.candidate_id];
		if (!d.action || duplicateTargets.has(d.target_requirement_uid)) return "needs_decision";
		if (d.action === "skip") return "skipped";
		if (d.action === "add") return "new";
		const old = current.get(d.target_requirement_uid);
		if (!old) return "needs_decision";
		return normalize(old.text) === normalize(candidate.requirement.text) ? "unchanged" : "updated";
	};
	const counts = preview.candidates.reduce((result, c) => {
		const kind = kindOf(c);
		result[kind] = (result[kind] || 0) + 1;
		return result;
	}, {});
	const activeCount = current.size + (counts.new || 0) - retiring.length;
	const stale = stalePreview || revision !== preview.base_project_revision;
	const effect = importEffect({ preview, current, decisions, counts, retiring, stale });
	const update = (candidate, value) => {
		const choice =
			value === "add" || value === "skip" || !value
				? { action: value, target_requirement_uid: null }
				: {
						action: normalize(current.get(value)?.text || "") === normalize(candidate.requirement.text) ? "keep" : "update",
						target_requirement_uid: value,
					};
		setDecisions((rows) => ({ ...rows, [candidate.candidate_id]: { candidate_id: candidate.candidate_id, ...choice } }));
		setConfirm(false);
	};
	const rows = preview.candidates.filter((candidate) => filter === "all" || kindOf(candidate) === filter);
	const opened = rows.find((candidate) => candidate.candidate_id === openCandidate);
	const openCandidateVisible = Boolean(opened);
	const sourceMatches = new Map(
		(opened?.suggestions || [])
			.filter((match) => match.verified_original_ids?.length && current.has(match.requirement_uid))
			.map((match) => [match.requirement_uid, match.verified_original_ids])
	);
	const [firstSourceMatch] = sourceMatches.keys();
	useEffect(() => {
		if (openCandidate && !openCandidateVisible) {
			filterControl.current?.focus();
			setOpenCandidate(null);
		}
	}, [openCandidate, openCandidateVisible]);
	const keepFocusClear = ({ target }) => {
		const bar = actionBar.current;
		if (!bar || bar.contains(target)) return;
		const focused = target.getBoundingClientRect();
		const actions = bar.getBoundingClientRect();
		if (focused.bottom > actions.top && focused.top < actions.bottom) {
			target.scrollIntoView({ block: "center", inline: "nearest" });
		}
	};
	return (
		<section className="requirement-import-review" aria-label="Compare incoming requirements" onFocusCapture={keepFocusClear}>
			<div className="import-review-heading">
				<h2 ref={heading} tabIndex={-1}>
					Compare incoming requirements
				</h2>
				<p>
					{preview.source_name} · Revision {preview.base_project_revision}
				</p>
			</div>
			{draft.error && <p role="alert">{draft.error}</p>}
			{draft.value.renewed && counts.needs_decision > 0 && (
				<p role="status" className="import-notice">
					Check the rows marked “Needs decision” before applying this comparison. Use the filter to see them together.
				</p>
			)}
			{preview.warnings.map((warning) => (
				<p key={warning} className="import-notice">
					{warning}
				</p>
			))}
			{evidenceFindings.length > 0 && (
				<Alert as="section" tone="warning" className="import-notice" aria-labelledby={evidenceId}>
					<h3 id={evidenceId}>Numeric source evidence needs review</h3>
					<p>Compare the incoming wording with the quoted source before deciding what to keep, update, or skip.</p>
					<ul>
						{evidenceFindings.map((finding, index) => (
							<li key={index}>
								<strong>{evidenceLabels[finding.kind]}</strong>
								{finding.requirement_id && ` · Incoming ${finding.requirement_id}`}
								{" · "}
								{[finding.source_label, ...finding.original_requirement_ids, finding.source_section].filter(Boolean).join(" · ")}
								<p>“{finding.excerpt}”</p>
							</li>
						))}
					</ul>
				</Alert>
			)}
			{preview.recovery_snapshot_ids.length > 0 && (
				<Disclosure>
					<summary>Restore saved baseline ({preview.current_requirements.length} requirements)</summary>
					{preview.current_requirements.map((r) => (
						<article key={r.requirement_uid}>
							<h4>
								{r.id} · {r.review_status}
							</h4>
							<p>{r.text}</p>
							<p className="helper-text">{r.sources?.map((source) => source.label).join(", ")}</p>
						</article>
					))}
				</Disclosure>
			)}
			{(stale || error) && <p role="alert">{error || "Project changed after this comparison. Compare again before applying."}</p>}
			<div className="import-review-toolbar">
				<Select ref={filterControl} aria-label="Filter import changes" value={filter} onChange={(e) => setFilter(e.target.value)}>
					<option value="all">All changes</option>
					{Object.entries(labels).map(([key, label]) => (
						<option key={key} value={key}>
							{label} ({key === "retiring" ? retiring.length : counts[key] || 0})
						</option>
					))}
				</Select>
				<p role="status">
					{counts.new || 0} added · {counts.updated || 0} updated · {retiring.length} retired · {activeCount} active requirements
				</p>
			</div>
			{rows.length > 0 ? (
				<TableScroll aria-label="Incoming requirement changes">
					<Table density="compact" className="review-rows import-candidate-table">
						<thead>
							<tr>
								<th scope="col">Incoming requirement</th>
								<th scope="col">Change</th>
								<th scope="col">Decision</th>
							</tr>
						</thead>
						<tbody>
							{rows.map((candidate) => {
								const { candidate_id: id } = candidate;
								const decision = decisions[id];
								const previous = current.get(decision.target_requirement_uid);
								const kind = kindOf(candidate);
								const expanded = openCandidate === id;
								const suggested = expanded && !decision.action && sourceMatches.size === 1 ? current.get(firstSourceMatch) : null;
								const comparison = previous || suggested;
								const duplicate = duplicateTargets.has(decision.target_requirement_uid);
								const decisionLabel = previous
									? `${decision.action === "keep" ? "Keep" : "Update"} ${previous.id}`
									: decision.action === "add"
										? "Add independently"
										: decision.action === "skip"
											? "Skip"
											: "Choose a decision";
								return (
									<Fragment key={id}>
										<tr className="import-candidate-row" data-expanded={expanded}>
											<th scope="row">
												<ReviewRowToggle
													expanded={expanded}
													controls={expanded ? detailId : undefined}
													onClick={() => setOpenCandidate(expanded ? null : id)}
													label={`Review incoming requirement: ${candidate.requirement.text}`}
												>
													{candidate.requirement.text}
												</ReviewRowToggle>
											</th>
											<td>
												<Badge
													className="workbench-status"
													icon={null}
													tone={kind === "needs_decision" ? "warning" : kind === "new" ? "success" : "neutral"}
												>
													{labels[kind]}
												</Badge>
											</td>
											<td>{duplicate ? "Resolve duplicate match" : decisionLabel}</td>
										</tr>
										{expanded && (
											<tr className="review-detail-row">
												<td colSpan={3} id={detailId}>
													<div className={`import-text-comparison${comparison ? "" : " single"}`}>
														{comparison && (
															<div>
																<h3>
																	{suggested ? "Suggested current requirement" : "Current requirement"} · {comparison.id}
																</h3>
																<p>{comparison.text}</p>
																{sourceMatches.has(comparison.requirement_uid) && (
																	<p className="helper-text">
																		Verified original IDs: {sourceMatches.get(comparison.requirement_uid).join(", ")}
																	</p>
																)}
															</div>
														)}
														<div>
															<h3>Incoming requirement</h3>
															<p>{candidate.requirement.text}</p>
														</div>
													</div>
													<p className="helper-text">{candidate.reason}</p>
													<label className="import-decision-field">
														Decision
														<Select
															aria-label={`Decision for ${id}`}
															value={decision.target_requirement_uid || decision.action}
															disabled={busy}
															onChange={(event) => update(candidate, event.target.value)}
														>
															<option value="">Choose a decision</option>
															<option value="add">Add independently</option>
															<option value="skip">Skip this incoming requirement</option>
															{sourceMatches.size > 0 && (
																<optgroup label="Verified source matches">
																	{Array.from(sourceMatches.keys(), (uid) => requirementOption(current.get(uid)))}
																</optgroup>
															)}
															{preview.current_requirements
																.filter((requirement) => !sourceMatches.has(requirement.requirement_uid))
																.map(requirementOption)}
														</Select>
													</label>
													{duplicate && (
														<p role="alert">Another incoming requirement targets this same requirement. Resolve the conflict.</p>
													)}
													<Disclosure>
														<summary>Source evidence and suggested matches</summary>
														<RequirementSourceEvidence requirement={candidate.requirement} />
														{candidate.suggestions.map((suggestion) => (
															<p key={suggestion.requirement_uid}>
																<strong>{current.get(suggestion.requirement_uid)?.id}</strong> — {suggestion.reason}
																<br />
																{current.get(suggestion.requirement_uid)?.text}
																{suggestion.verified_original_ids?.length > 0 && (
																	<>
																		<br />
																		Verified original IDs: {suggestion.verified_original_ids.join(", ")}
																	</>
																)}
															</p>
														))}
													</Disclosure>
												</td>
											</tr>
										)}
									</Fragment>
								);
							})}
						</tbody>
					</Table>
				</TableScroll>
			) : (
				filter !== "retiring" && <CollectionState kind="filtered">No incoming requirements match this filter.</CollectionState>
			)}
			<Disclosure className="import-scope">
				<summary>Replacement scope ({scope.length} existing requirements)</summary>
				<p>
					Select only the existing requirements covered by this incoming version. Selected requirements without an incoming match will
					retire. Leave empty when adding a new source.
				</p>
				{preview.suggested_update_scope.length > 0 && (
					<Button
						className="secondary"
						disabled={busy}
						onClick={() => {
							setScope(preview.suggested_update_scope);
							setConfirm(false);
						}}
					>
						Use suggested refinement scope
					</Button>
				)}
				{preview.current_requirements.map((r) => (
					<label key={r.requirement_uid}>
						<Checkbox
							type="checkbox"
							checked={scope.includes(r.requirement_uid)}
							disabled={busy}
							onChange={(e) => {
								setScope((old) => (e.target.checked ? [...old, r.requirement_uid] : old.filter((uid) => uid !== r.requirement_uid)));
								setConfirm(false);
							}}
						/>{" "}
						<span>
							{r.id} — {r.text}
						</span>
					</label>
				))}
			</Disclosure>
			{retiring.length > 0 && (
				<div className="import-retirements">
					<h4>Retiring ({retiring.length})</h4>
					{retiring.map((r) => (
						<p key={r.requirement_uid}>
							<strong>{r.id}</strong> — {r.text}
						</p>
					))}
					<label>
						<Checkbox type="checkbox" checked={confirm} disabled={busy} onChange={(e) => setConfirm(e.target.checked)} /> Retire these{" "}
						{retiring.length} requirements when applying this update; retain their history.
					</label>
				</div>
			)}
			<div className="import-apply-bar" ref={actionBar}>
				<span id={effectId}>{effect.description}</span>
				{!effect.finishOnly && (
					<Button variant="secondary" onClick={() => void finish("cancel")} disabled={busy}>
						Cancel import
					</Button>
				)}
				<Button
					className="secondary"
					disabled={busy || Boolean(preview.recovery_snapshot_ids.length)}
					onClick={() => onAction("compare", (next) => initialReview(next, preview, decisions))}
				>
					Compare again
				</Button>
				{effect.finishOnly ? (
					<Button aria-describedby={effectId} disabled={busy} onClick={() => void finish("cancel")}>
						Finish without changes
					</Button>
				) : (
					<Button
						aria-describedby={effectId}
						disabled={busy || stale || Boolean(counts.needs_decision) || (retiring.length > 0 && !confirm)}
						onClick={() =>
							void finish("apply", {
								base_project_revision: preview.base_project_revision,
								decisions: Object.values(decisions),
								update_scope: scope,
								confirm_retirements: confirm,
							})
						}
					>
						{busy ? "Saving…" : effect.label || "Apply reviewed changes"}
					</Button>
				)}
			</div>
		</section>
	);
}
