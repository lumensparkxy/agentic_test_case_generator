import { useLayoutEffect, useRef, useState } from "react";
import ExecutionReport from "./ExecutionReport";
import SavedFileReport from "./SavedFileReport";
import RouteLink from "../../app/RouteLink";
import { buildSavedFileReportPath, getSavedFileReportId } from "../../app/savedFileReportLinks";
import ExecutionSetupSummary from "../generation/ExecutionSetupSummary";
import { Surface } from "../ui/surfaces";
import { Checkbox, Textarea, Button } from "../ui/controls";
const EXPORT_FORMATS = [
	{ format: "csv", className: "csv", icon: "📄", label: "CSV", description: "Excel compatible" },
	{ format: "excel", className: "excel", icon: "📊", label: "Excel", description: "Formatted .xlsx" },
	{ format: "json", className: "json", icon: "🧾", label: "JSON", description: "API/Import ready" },
];

function ExportReceipt({ download, projectId, suiteChangedAfterDownload, backToTestsPath, navigate }) {
	const notice = useRef(null);
	const reportLink = useRef(null);
	const hadDownload = useRef(Boolean(download));
	useLayoutEffect(() => {
		// Only a new download should move focus. Returning from the report or
		// refreshing the project can render the same receipt again.
		const completed = download && !hadDownload.current;
		hadDownload.current = Boolean(download);
		if (!completed) return;
		const active = document.activeElement;
		if (active !== document.body && !active?.matches(".export-btn")) return;
		(reportLink.current || notice.current).focus({ preventScroll: true });
		notice.current.scrollIntoView({ block: "center" });
	}, [download]);

	return (
		<div
			ref={notice}
			className={download ? "workflow-result-notice success export-receipt" : undefined}
			tabIndex={download ? -1 : undefined}
		>
			<div role="status" aria-label={download ? "Export receipt" : undefined} aria-atomic="true">
				{download && (
					<>
						<p>
							<strong>{download.message}</strong>
						</p>
						{Number.isInteger(download.sourceRevision) && <p>Source project revision {download.sourceRevision}</p>}
					</>
				)}
			</div>
			{download?.reportId && (
				<RouteLink ref={reportLink} to={buildSavedFileReportPath(projectId, download.reportId)} navigate={navigate}>
					Open saved report for this download
				</RouteLink>
			)}
			{download && suiteChangedAfterDownload && (
				<div>
					<p>The saved test suite changed after this download.</p>
					<RouteLink to={backToTestsPath} navigate={navigate}>
						Open Generated Test Cases before exporting again
					</RouteLink>
				</div>
			)}
		</div>
	);
}

export default function ExportPanel({
	testCases,
	testCaseReview,
	executionRunResult,
	currentSuiteSnapshotId,
	renderSuiteQuality,
	declaredSetup,
	reviewedDesignAvailable,
	currentProject,
	accountId,
	savedFileReportLink,
	location,
	navigate,
	request,
	exportReviewApproved,
	savedSuiteExportBlocker,
	savedSuiteSourcesStale,
	staleExportReviewPath,
	exportRequiresOverride,
	exportGateLocked,
	draftExportOverrideRequested,
	setDraftExportOverrideRequested,
	draftReasonField,
	setDraftExportOverrideReason,
	isExporting,
	authActionDisabled,
	exportToFormat,
	exportResult,
	suiteChangedAfterDownload,
	exportError,
	goPrev,
	backToTestsPath,
}) {
	const projectId = currentProject?.project_id;
	// Reuse the report's validated lookup. Never transfer the previous run's
	// cases to a different account, project, suite or execution.
	const [evidence, setEvidence] = useState(null);
	const run = executionRunResult;
	const scope = JSON.stringify([accountId, projectId, currentSuiteSnapshotId, run?.run_record_id, run?.run_id, run?.snapshot_id]);
	if (savedFileReportLink && projectId) {
		return (
			<SavedFileReport
				key={JSON.stringify([accountId, projectId, savedFileReportLink.reportId])}
				accountId={accountId}
				projectId={projectId}
				currentProjectRevision={currentProject.current_revision}
				reportId={savedFileReportLink.reportId}
				location={location}
				request={request}
				navigate={navigate}
			/>
		);
	}
	const runIds = new URLSearchParams(location.search).getAll("run");
	const runRecordId = runIds.length === 1 ? runIds[0] : "";
	const exportDisabled = testCases.length === 0 || isExporting || authActionDisabled || exportGateLocked;
	const reviewPath = savedSuiteSourcesStale ? staleExportReviewPath : savedSuiteExportBlocker ? backToTestsPath : "";
	const executionReport = (
		<ExecutionReport
			suiteStale={savedSuiteSourcesStale || currentProject?.stage_state?.execution?.stale}
			onEvidence={!runRecordId && currentSuiteSnapshotId ? (result) => setEvidence({ scope, run: result }) : undefined}
			currentProject={currentProject}
			accountId={accountId}
			executionRunResult={executionRunResult}
			currentSuiteSnapshotId={currentSuiteSnapshotId}
			runRecordId={runRecordId}
			request={request}
			location={location}
			navigate={navigate}
		/>
	);

	if (runIds.length > 0) {
		return (
			<Surface as="section" className="panel">
				<h2 className="panel-title">Saved execution</h2>
				{runRecordId ? executionReport : <p role="status">This saved execution is unavailable.</p>}
			</Surface>
		);
	}
	const reportSnapshot = currentProject?.current_snapshots?.reports;
	const latestFileReportId = getSavedFileReportId(reportSnapshot?.operation, reportSnapshot?.snapshot_id);
	const download = exportResult?.projectId === projectId && exportResult?.accountId === accountId ? exportResult : null;

	return (
		<Surface as="section" className="panel">
			<h2 className="panel-title">Export Test Cases</h2>
			{projectId && latestFileReportId && latestFileReportId !== download?.reportId && (
				<p>
					<RouteLink to={buildSavedFileReportPath(projectId, latestFileReportId)} navigate={navigate}>
						Open latest saved file report
					</RouteLink>
				</p>
			)}
			{renderSuiteQuality(evidence?.scope === scope ? evidence.run : undefined)}
			{testCases.length > 0 && (
				<div
					className={`export-readiness-card ${savedSuiteSourcesStale || exportRequiresOverride ? "locked" : exportReviewApproved ? "approved" : ""}`}
				>
					<div>
						{reviewedDesignAvailable ? (
							<h3 className="section-subtitle">Reviewed design ready to export</h3>
						) : (
							<strong>
								{savedSuiteSourcesStale
									? "Export unavailable for stale sources"
									: exportRequiresOverride
										? "Export locked by review gate"
										: exportReviewApproved
											? "Approved for export"
											: "Ready to export"}
							</strong>
						)}
						<p>
							{reviewedDesignAvailable
								? "Download the saved suite with its design assessment, source evidence, and separate browser setup status."
								: savedSuiteSourcesStale
									? "Refresh and review the saved suite against the current sources before exporting."
									: savedSuiteExportBlocker
										? `${savedSuiteExportBlocker} Provide a reason to export the current cases as a draft.`
										: exportRequiresOverride
											? testCaseReview?.approved
												? "The suite is incomplete or its saved approval is unavailable. Provide a reason to export this draft."
												: testCaseReview?.summary || "No review decision is available. Provide a reason to export this draft."
											: exportReviewApproved
												? testCaseReview?.summary || "The latest generated test cases passed the review gate."
												: "No review decision is available for this export."}
						</p>
						{reviewPath && (
							<RouteLink to={reviewPath} navigate={navigate}>
								{savedSuiteSourcesStale ? "Open current review" : "Open test review"}
							</RouteLink>
						)}
					</div>
					{exportRequiresOverride && (
						<div className="draft-export-override">
							<label className="draft-export-toggle">
								<Checkbox
									type="checkbox"
									checked={draftExportOverrideRequested}
									onChange={(event) => setDraftExportOverrideRequested(event.target.checked)}
								/>
								<span>Export draft anyway</span>
							</label>
							{draftExportOverrideRequested && (
								<>
									<Textarea
										aria-invalid={draftReasonField.excess > 0}
										aria-describedby="draft-export-reason-help"
										className="draft-export-reason"
										placeholder="Reason for exporting this draft"
										aria-label="Reason for exporting this draft"
										value={draftReasonField.value}
										onChange={(event) => setDraftExportOverrideReason(event.target.value)}
									/>
									<p id="draft-export-reason-help" role={draftReasonField.excess ? "alert" : undefined}>
										Use {draftReasonField.limit.toLocaleString("en-US")} characters or fewer.
										{draftReasonField.excess > 0 &&
											` Remove ${draftReasonField.excess} more character${draftReasonField.excess === 1 ? "" : "s"} to export.`}
									</p>
								</>
							)}
						</div>
					)}
				</div>
			)}
			<div className="export-section">
				<h3 className="section-subtitle">{reviewedDesignAvailable ? "Export reviewed design" : "📥 Quick Export"}</h3>
				{exportError && (
					<div className="workflow-result-notice warning" role="alert">
						<p>{exportError}</p>
					</div>
				)}
				<div className="export-buttons">
					{EXPORT_FORMATS.map((item) => (
						<Button
							key={item.format}
							variant="secondary"
							className={`export-btn ${item.className}`}
							onClick={() => exportToFormat(item.format)}
							disabled={exportDisabled}
						>
							<span className="export-icon" aria-hidden="true">
								{item.icon}
							</span>
							<span className="export-label">
								{reviewedDesignAvailable
									? `Export reviewed design as ${item.label}`
									: exportRequiresOverride
										? `Draft ${item.label}`
										: item.label}
							</span>
							<span className="export-desc">{item.description}</span>
						</Button>
					))}
				</div>
				<ExportReceipt
					download={download}
					projectId={projectId}
					suiteChangedAfterDownload={suiteChangedAfterDownload}
					backToTestsPath={backToTestsPath}
					navigate={navigate}
				/>
				<p className="helper-text">Filenames include the project name and export time in UTC.</p>
			</div>
			{executionReport}
			{declaredSetup && <ExecutionSetupSummary declaredSetup={declaredSetup} projectId={projectId} navigate={navigate} />}
			<div className="panel-nav">
				<Button onClick={backToTestsPath ? () => navigate(backToTestsPath) : goPrev} className="secondary">
					{backToTestsPath ? "Back to tests" : "Back"}
				</Button>
			</div>
		</Surface>
	);
}
