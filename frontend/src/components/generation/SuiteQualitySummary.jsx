import { Disclosure, Surface } from "../ui/surfaces";
import RouteLink from "../../app/RouteLink";
import { buildSavedExecutionRunPath } from "../../app/executionFindings";
import { buildDeclaredBrowserPrerequisitePath } from "../../app/declaredBrowserSetup";
import "./SuiteQualitySummary.css";

const QUALITY_LABELS = {
	complete: "Complete",
	incomplete: "Incomplete",
	current: "Current",
	stale: "Stale",
	approved: "Approved",
	changes_requested: "Changes requested",
	unavailable: "Unavailable",
	blocked: "Blocked",
	not_assessed: "Not assessed",
};
const RUN_LABELS = {
	passed: "Passed",
	failed: "Failed",
	flaky: "Flaky",
	skipped: "Skipped",
	invalid: "Invalid",
	incomplete: "Incomplete",
	cancelled: "Cancelled",
	disabled: "Disabled",
	blocked: "Blocked",
};

export function findExactSuiteRun(project, suiteSnapshotId, liveRun) {
	const projectId = project?.project_id;
	if (!projectId || !suiteSnapshotId) return null;
	const matchesSuite = (run) => run?.run_id && run.source_snapshot_id === suiteSnapshotId;
	if (liveRun?.preview?.readiness?.project_id === projectId && matchesSuite(liveRun)) return liveRun;
	const snapshot = project?.current_snapshots?.execution;
	if (snapshot?.project_id === projectId && snapshot.source_snapshot_id === suiteSnapshotId && snapshot.payload?.run_id) {
		return { project_revision: snapshot.project_revision, ...snapshot.payload, source_snapshot_id: snapshot.source_snapshot_id };
	}
	return project?.execution_runs?.find((run) => run.project_id === projectId && matchesSuite(run)) || null;
}

function EvidenceItems({ children, as: Element = "div" }) {
	if (children.length <= 3) return <Element>{children}</Element>;
	return (
		<>
			<Element>{children.slice(0, 3)}</Element>
			<Disclosure>
				<summary>Show {children.length - 3} more</summary>
				<Element>{children.slice(3)}</Element>
			</Disclosure>
		</>
	);
}

function ExecutionScope({ run, cases, stale, projectId, navigate }) {
	if (!run) return "No matching run evidence";
	const active = new Set(cases.filter((item) => item.id && item.status !== "Deprecated").map((item) => item.id));
	const outcomes = new Map();
	for (const { source_test_case_id: id, status } of run.results || []) {
		if (!active.has(id)) continue;
		if (!outcomes.has(id)) outcomes.set(id, new Set());
		outcomes.get(id).add(status);
	}
	const executed = [...outcomes.values()].filter((statuses) => ["passed", "failed", "flaky"].some((status) => statuses.has(status))).length;
	const historical = stale || run.historical;
	return (
		<>
			{RUN_LABELS[run.status] || "Recorded"} · {outcomes.size ? `${executed} of ${active.size} cases run` : "Case details unavailable"}
			<p>
				{historical ? "Historical run" : "Run"} ·{" "}
				{Number.isInteger(run.project_revision) ? `project revision ${run.project_revision}` : "revision unavailable"}
			</p>
			{outcomes.size > 0 && (
				<EvidenceItems as="ul">
					{[...outcomes].map(([id, statuses]) => (
						<li key={id}>
							{id} · {[...statuses].map((status) => RUN_LABELS[status] || "Recorded").join(", ")}
						</li>
					))}
				</EvidenceItems>
			)}
			{run.run_record_id && (
				<RouteLink to={buildSavedExecutionRunPath(projectId, run.run_record_id)} navigate={navigate}>
					Open run evidence
				</RouteLink>
			)}
		</>
	);
}

export default function SuiteQualitySummary({
	projectId,
	navigate,
	cases = [],
	declaredSetup,
	executionStale,
	snapshotId,
	quality,
	sourceStale,
	designDeliveryEnabled,
	reviewedDesignAvailable,
	targetReadiness,
	executionRun,
	compact = false,
}) {
	const fileDelivery = reviewedDesignAvailable
		? "Reviewed design ready"
		: designDeliveryEnabled === false
			? "Reviewed design disabled"
			: "Reviewed design unavailable";
	const designStatus = QUALITY_LABELS[quality?.design_status] || "Unknown";
	const sourceFreshness = sourceStale ? "Stale" : QUALITY_LABELS[quality?.source_freshness] || "Unknown";
	const rows = [
		["Independent design", designStatus],
		["Source freshness", sourceFreshness],
		["Scenario approval", QUALITY_LABELS[quality?.scenario_decision] || "Unavailable"],
		["Human suite acceptance", QUALITY_LABELS[quality?.human_acceptance] || "Unavailable"],
		[
			"Declared setup",
			<>
				{QUALITY_LABELS[quality?.declared_setup] || "Unknown"}
				{executionRun && declaredSetup && (
					<EvidenceItems>
						{declaredSetup.blockers.map(({ testCase, prerequisite }) => (
							<p key={JSON.stringify([testCase.id, prerequisite.name])}>
								<RouteLink
									to={buildDeclaredBrowserPrerequisitePath(projectId, snapshotId, testCase.id, prerequisite.name)}
									navigate={navigate}
								>
									Review setup for {testCase.id}
								</RouteLink>{" "}
								· {prerequisite.name}
							</p>
						))}
					</EvidenceItems>
				)}
			</>,
		],
		["Target readiness", targetReadiness],
		[
			"Execution result",
			<ExecutionScope run={executionRun} cases={cases} stale={sourceStale || executionStale} projectId={projectId} navigate={navigate} />,
		],
		["File delivery", fileDelivery],
	];

	const details = (
		<>
			<dl className="suite-quality-evidence">
				{rows.map(([label, value]) => (
					<div key={label}>
						<dt>{label}</dt>
						<dd>{value}</dd>
					</div>
				))}
			</dl>
			<Disclosure className="suite-quality-references">
				<summary>Saved evidence references</summary>
				<p>
					Suite snapshot <code>{snapshotId}</code>
				</p>
				{quality?.scenario_snapshot_id && (
					<p>
						Scenario snapshot <code>{quality.scenario_snapshot_id}</code>
					</p>
				)}
				{quality?.scenario_review_id && (
					<p>
						Scenario decision <code>{quality.scenario_review_id}</code>
					</p>
				)}
				{executionRun?.run_id && (
					<p>
						Execution run <code>{executionRun.run_id}</code>
					</p>
				)}
			</Disclosure>
		</>
	);

	return (
		<Surface as="section" className="project-sync-summary" aria-label="Saved suite quality">
			{compact ? (
				<Disclosure className="suite-quality-details">
					<summary>
						<span className="suite-quality-overview">
							<strong>Saved suite quality</strong>
							<span>Independent design {designStatus}</span>
							<span>Source freshness {sourceFreshness}</span>
							{quality?.human_acceptance === "changes_requested" && <span>Human suite acceptance {QUALITY_LABELS.changes_requested}</span>}
						</span>
					</summary>
					{details}
				</Disclosure>
			) : (
				<>
					<h3 className="section-subtitle">Saved suite quality</h3>
					{details}
				</>
			)}
		</Surface>
	);
}
