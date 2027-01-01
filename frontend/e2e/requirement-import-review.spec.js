import { expect, test } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { seedAuthenticatedSession } from "./support/auth.js";
import { installWorkspaceApi, projectDetailFixture, workspaceProjectFixture, workspaceSummaryFixture } from "./support/workspace.js";

const ID = "requirement-import-review";
const when = "2026-09-12T06:00:00Z";
const originals = Array.from({ length: 8 }, (_, i) => ({
	id: `REQ-${String(i + 1).padStart(3, "0")}`,
	requirement_uid: `original-${i + 1}`,
	text: `The system shall preserve task behavior ${i + 1}.`,
	review_status: "Approved",
	source_system: "file",
	source_path: "audit-requirements.md",
	content_version: 1,
	lifecycle_status: "active",
	quality_flags: [],
	sources: [
		{
			source_id: "document",
			source_version: "v1",
			import_id: "original",
			label: "audit-requirements.md",
			excerpt: `Task behavior ${i + 1}`,
		},
	],
}));
const incoming = ["The agricultural portal displays PDF resources.", "The reader presents hierarchical category navigation."].map(
	(text, i) => ({
		candidate_id: `incoming-${i + 1}`,
		requirement: { id: `REQ-00${i + 1}`, text, source_system: "jira", source_issue_key: "TX-6" },
		classification: "new",
		target_requirement_uid: null,
		reason: "No matching requirement found; add to the project.",
		suggestions: [],
	})
);

async function setup(
	page,
	{
		candidates = incoming,
		recomparedCandidates,
		revision = 7,
		currentRequirements,
		failedApply = false,
		extractionInterruption,
		connector,
		pendingOnLoad = false,
		inputsWorkspace = false,
		emptyBaseline = false,
		sourceName = "TX-6",
		sourceEvidenceFindings = [],
	} = {}
) {
	await seedAuthenticatedSession(page);
	const baseline = emptyBaseline ? [] : originals;
	const requirementsSnapshotId = currentRequirements ? "revised" : "original";
	const summary = workspaceProjectFixture({ project_id: ID, name: "Audit project", project_revision: revision });
	let project = projectDetailFixture(summary, {
		current_revision: revision,
		stage_state: {
			requirements: { version: currentRequirements ? 2 : 1, approved: true, current_snapshot_id: requirementsSnapshotId },
			test_cases: { version: 1, approved: true, current_snapshot_id: "tests", stale: false },
		},
		current_snapshots: {
			requirements: { snapshot_id: requirementsSnapshotId, payload: { requirements: structuredClone(currentRequirements || baseline) } },
			test_cases: {
				snapshot_id: "tests",
				payload: { test_cases: [{ id: "TC-001", title: "Existing task test", linked_requirement_ids: ["REQ-001"], steps: [] }] },
			},
		},
	});
	const preview = {
		import_id: "import-1",
		project_id: ID,
		base_project_revision: 7,
		source_name: sourceName,
		operation: connector === "azure-devops" ? "requirements.import.azure_devops" : "requirements.import.jira",
		status: "pending",
		created_at: when,
		current_requirements: structuredClone(baseline),
		candidates: structuredClone(candidates),
		suggested_update_scope: [],
		counts: {},
		warnings: [],
		source_evidence_findings: sourceEvidenceFindings,
		recovery_snapshot_ids: [],
	};
	let pending = pendingOnLoad ? [preview] : [];
	const applies = [];
	const guidanceReads = [];
	const summaryReads = [];
	await installWorkspaceApi(page, { summary: workspaceSummaryFixture({ projects: [summary] }), projectDetails: { [ID]: project } });
	await page.route(`**/projects/${ID}/orchestrator/status`, (route) => {
		guidanceReads.push(project.current_revision);
		const pending = project.current_snapshots.requirements.payload.requirements.some((r) => r.review_status !== "Approved");
		return route.fulfill({
			json: {
				project_id: ID,
				project_revision: project.current_revision,
				stages: {},
				next_actions: pending
					? [
							{
								action: "approve",
								stage: "requirements",
								label: "Review Requirements",
								primary: true,
								enabled: true,
								reason: "Review incoming requirements before applying changes.",
							},
						]
					: [],
			},
		});
	});
	await page.route("**/workspace/summary?*", (route) => {
		summaryReads.push(project.current_revision);
		return route.fulfill({ json: workspaceSummaryFixture({ projects: [{ ...summary, project_revision: project.current_revision }] }) });
	});

	await page.route(`**/projects/${ID}`, (route) => route.fulfill({ json: project }));
	await page.route(`**/projects/${ID}/requirement-imports`, (route) => route.fulfill({ json: pending }));
	if (inputsWorkspace) {
		await page.route(`**/projects/${ID}/requirement-imports/extraction-status`, (route) =>
			route.fulfill({ json: { enabled: true, blocked: false, attempt: null } })
		);
	}
	const extractions = [];
	const finishExtraction = (route, input) => {
		const request = route.request();
		extractions.push({ id: request.headers()["x-request-id"], body: input });
		if (extractions.length === 1 && extractionInterruption === "rejected-feedback")
			return route.fulfill({ status: 422, json: { detail: "The requested correction could not be applied." } });
		if (extractions.length === 1 && extractionInterruption === "failed")
			return route.fulfill({ status: 503, json: { detail: "Project persistence is unavailable." } });
		pending = [preview];
		if (extractions.length === 1 && extractionInterruption === "transport") return route.abort("failed");
		if (extractions.length <= 2 && extractionInterruption === "repeated-transport") return route.abort("failed");
		if (extractions.length === 1 && extractionInterruption === "unconfirmed")
			return route.fulfill({ status: 503, json: { detail: { code: "requirement_extraction_unconfirmed" } } });
		if (extractions.length === 1 && extractionInterruption === "gateway")
			return route.fulfill({ status: 504, contentType: "text/html", body: "<h1>Gateway timeout</h1>" });
		return route.fulfill({ json: preview });
	};
	await page.route("**/requirements/parse", (route) => {
		const request = route.request();
		const body = request.postData();
		expect(body).toContain('name="import_mode"');
		expect(body).toContain("review");
		const boundary = request.headers()["content-type"].split("boundary=")[1];
		return finishExtraction(route, body.replaceAll(boundary, "boundary"));
	});
	if (connector) {
		const isJira = connector === "jira";
		const endpoints = isJira
			? {
					connection: { connected: true, connection: { site_url: "https://jira.example.test" } },
					"projects?*": { projects: [{ project_id: "123", key: "QA", name: "QA Project" }] },
					"projects/*/issue-types": { issue_types: [{ name: "Epic" }] },
					"issues/search?*": { issues: [{ key: "QA-416", issue_type: "Epic", summary: "Synthetic Jira source" }] },
				}
			: {
					connection: { connected: true, connection: { default_project: "QA Project" } },
					"projects?*": { projects: [{ project_id: "123", name: "QA Project" }] },
					"projects/*/work-item-types": { work_item_types: [{ name: "Feature" }] },
					"work-items/search?*": { work_items: [{ work_item_id: 416, work_item_type: "Feature", title: "Synthetic Azure DevOps source" }] },
				};
		for (const [endpoint, payload] of Object.entries(endpoints)) {
			await page.route(`**/integrations/${connector}/${endpoint}`, (route) => route.fulfill({ json: payload }));
		}
		await page.route(`**/integrations/${connector}/import`, (route) => finishExtraction(route, route.request().postDataJSON()));
	}
	const finalPreview = recomparedCandidates ? { ...preview, import_id: "import-2", candidates: recomparedCandidates } : preview;
	if (recomparedCandidates) {
		await page.route(`**/projects/${ID}/requirement-imports/import-1/compare`, (route) => {
			pending = [finalPreview];
			return route.fulfill({ json: finalPreview });
		});
	}
	await page.route(`**/projects/${ID}/requirement-imports/${finalPreview.import_id}`, (route) => {
		expect(route.request().method()).toBe("DELETE");
		pending = [];
		return route.fulfill({ status: 204 });
	});
	await page.route(`**/projects/${ID}/requirement-imports/${finalPreview.import_id}/apply`, (route) => {
		const payload = route.request().postDataJSON();
		applies.push(payload);
		if (failedApply && applies.length === 1)
			return route.fulfill({ status: 503, json: { detail: "Temporary apply failure. Retry the same reviewed changes." } });
		let rows = structuredClone(baseline);
		const targeted = new Set();
		let number = 9;
		const counts = { added: 0, updated: 0, retired: 0 };
		for (const choice of payload.decisions) {
			const c = finalPreview.candidates.find((item) => item.candidate_id === choice.candidate_id);
			if (choice.action === "add") {
				rows.push({
					...c.requirement,
					id: `REQ-${String(number++).padStart(3, "0")}`,
					requirement_uid: c.candidate_id,
					review_status: "Needs Review",
					content_version: 1,
				});
				counts.added++;
			}
			if (["update", "keep"].includes(choice.action)) {
				targeted.add(choice.target_requirement_uid);
				rows = rows.map((r) =>
					r.requirement_uid === choice.target_requirement_uid
						? {
								...r,
								text: c.requirement.text,
								review_status: choice.action === "update" ? "Needs Review" : r.review_status,
								content_version: choice.action === "update" ? 2 : 1,
								sources: [...r.sources, { source_id: "jira", source_version: "v1", label: "TX-6", excerpt: c.requirement.text }],
							}
						: r
				);
				if (choice.action === "update") counts.updated++;
			}
		}
		const retired = rows
			.filter((r) => payload.update_scope.includes(r.requirement_uid) && !targeted.has(r.requirement_uid))
			.map((r) => ({ ...r, lifecycle_status: "retired" }));
		rows = rows.filter((r) => !retired.some((old) => old.requirement_uid === r.requirement_uid));
		counts.retired = retired.length;
		counts.active = rows.length;
		project = {
			...project,
			current_revision: 8,
			stage_state: {
				...project.stage_state,
				requirements: {
					...project.stage_state.requirements,
					current_snapshot_id: "combined",
					approved: rows.every((r) => r.review_status === "Approved"),
				},
				test_cases: { ...project.stage_state.test_cases, stale: true },
			},
			current_snapshots: {
				...project.current_snapshots,
				requirements: { snapshot_id: "combined", payload: { requirements: rows, retired_requirements: retired, import_changes: counts } },
			},
		};
		pending = [];
		return route.fulfill({ json: project });
	});
	await page.goto(`/projects/${ID}/${inputsWorkspace ? "inputs" : "requirements"}`);
	await expect(page.getByRole("heading", { name: inputsWorkspace ? "Inputs" : "Requirement Review Workbench", exact: true })).toBeVisible();
	return { applies, extractions, preview, guidanceReads, summaryReads, getProject: () => project };
}

async function startExtraction(page) {
	const open = page.getByRole("button", { name: "Import requirements", exact: true });
	if (await open.isVisible()) await open.click();
	await page
		.locator('input[type="file"]')
		.setInputFiles({ name: "new.md", mimeType: "text/markdown", buffer: Buffer.from("Incoming requirements") });
	await page.getByRole("button", { name: "Parse Requirements", exact: true }).click();
}
async function stage(page) {
	await startExtraction(page);
	await expect(page.getByRole("heading", { name: "Compare incoming requirements" })).toBeFocused();
	await expect(page.getByRole("heading", { name: "Upload Requirements", exact: true })).toBeHidden();
}
const workbench = (page) => page.getByRole("region", { name: "Project requirements table", exact: true });
const openRequirement = (page, id) =>
	workbench(page)
		.getByRole("button", { name: new RegExp(`^Review ${id}:`) })
		.click();
const openIncoming = (page, text = incoming[0].requirement.text) =>
	page.getByRole("button", { name: `Review incoming requirement: ${text}`, exact: true }).click();

for (const interruption of ["transport", "unconfirmed", "gateway"]) {
	test(
		`recovers a ${interruption} extraction response with the same upload and request ID`,
		{ tag: interruption === "transport" ? "@p1" : [] },
		async ({ page }) => {
			const state = await setup(page, { extractionInterruption: interruption });
			await stage(page);
			expect(state.extractions).toHaveLength(2);
			expect(state.extractions[0].id).toBeTruthy();
			expect(state.extractions[1]).toEqual(state.extractions[0]);
			expect(state.applies).toHaveLength(0);
			expect(state.getProject().current_revision).toBe(7);
			expect(state.getProject().current_snapshots.requirements.payload.requirements).toHaveLength(8);
		}
	);
}

test("a rejected extraction shows an error and keeps the file available to retry", { tag: "@p1" }, async ({ page }) => {
	const state = await setup(page, { extractionInterruption: "failed" });
	await startExtraction(page);
	await expect(
		page.locator("#requirement-import-setup").getByRole("alert").filter({ hasText: "Project persistence is unavailable" })
	).toBeVisible();
	await expect(page.locator(".feedback-section").getByRole("alert", { includeHidden: true })).toHaveCount(0);
	expect(state.extractions).toHaveLength(1);
	expect(state.applies).toHaveLength(0);
	await page.getByRole("button", { name: "Parse Requirements", exact: true }).click();
	await expect(page.getByRole("heading", { name: "Compare incoming requirements" })).toBeFocused();
	expect(state.extractions).toHaveLength(2);
	expect(state.extractions[1].id).not.toBe(state.extractions[0].id);
});

test("an uncertain extraction keeps the request ID when the user retries the same file", { tag: "@p1" }, async ({ page }) => {
	const state = await setup(page, { extractionInterruption: "repeated-transport" });
	await startExtraction(page);
	await expect(page.getByRole("alert").filter({ hasText: "The requirements preview could not be confirmed" })).toBeVisible();
	expect(state.extractions).toHaveLength(2);
	await page.getByRole("button", { name: "Parse Requirements", exact: true }).click();
	await expect(page.getByRole("heading", { name: "Compare incoming requirements" })).toBeFocused();
	expect(state.extractions).toEqual(Array(3).fill(state.extractions[0]));
	expect(state.applies).toHaveLength(0);
});

test("rejected feedback stays beside the correction and retries without a file", async ({ page }) => {
	const inputsWorkspace = process.env.E2E_PROJECT_WORKSPACES_V2 === "true";
	const { extractions, applies } = await setup(page, { inputsWorkspace, extractionInterruption: "rejected-feedback" });
	if (inputsWorkspace) await page.getByRole("button", { name: "Review scope", exact: true }).click();
	await page.getByText("Human Feedback", { exact: true }).click();
	const panel = page.locator(".feedback-section");
	const editor = panel.getByRole("textbox", { name: "Requirement feedback" });
	const submit = panel.getByRole("button", { name: /Implement Changes/i });
	const feedback = "Clarify who approves REQ-001.";
	const rejection = "The requested correction could not be applied.";
	const importSetup = page.locator("#requirement-import-setup");
	await editor.fill(feedback);
	await submit.click();
	const alert = panel.getByRole("alert").filter({ hasText: rejection });
	await expect(alert).toBeFocused();
	await expect(alert).toBeInViewport();
	await expect(editor).toHaveAccessibleDescription(rejection);
	await expect(page).toHaveURL(`/projects/${ID}/${inputsWorkspace ? "review" : "requirements"}`);
	await expect(importSetup).toBeHidden();
	await expect(importSetup.getByText(rejection)).toHaveCount(0);
	await expect(editor).toHaveValue(feedback);
	await expect(submit).toBeEnabled();
	expect(extractions).toHaveLength(1);
	expect(extractions[0].body).toContain(`name="feedback"\r\n\r\n${feedback}\r\n`);
	expect(extractions[0].body).not.toContain('name="file"');

	await submit.click();
	const comparison = page.getByRole("heading", { name: "Compare incoming requirements" });
	await expect(comparison).toBeVisible();
	if (inputsWorkspace) await expect(page).toHaveURL(`/projects/${ID}/inputs`);
	expect(extractions).toHaveLength(2);
	expect(extractions[1].body).toBe(extractions[0].body);
	expect(extractions[1].id).not.toBe(extractions[0].id);
	await page.getByRole("button", { name: "Cancel import" }).click();
	await page.getByRole("button", { name: "Import requirements", exact: true }).click();
	await expect(importSetup).toBeVisible();
	await expect(page.getByText(rejection, { exact: true })).toHaveCount(0);
	await startExtraction(page);
	await expect(comparison).toBeVisible();
	expect(extractions).toHaveLength(3);
	expect(extractions[2].body).toContain('name="file"; filename="new.md"');
	expect(extractions[2].body).not.toContain('name="feedback"');
	expect(applies).toEqual([]);
});

test("feedback and its retry exclude unsubmitted requirement sources", { tag: "@p1" }, async ({ page }) => {
	const inputsWorkspace = process.env.E2E_PROJECT_WORKSPACES_V2 === "true";
	const { extractions } = await setup(page, { inputsWorkspace, extractionInterruption: "repeated-transport" });
	const button = (name) => page.getByRole("button", { name, exact: true });
	const paste = page.getByRole("radio", { name: "Paste text", exact: true });
	const draft = "Unsubmitted policy for a different project.";
	const upload = { name: "draft.md", mimeType: "text/markdown", buffer: Buffer.from(draft) };
	const feedback = "Clarify the approval step for REQ-001.";
	const submitFeedback = async () => {
		if (inputsWorkspace) await button("Review scope").click();
		else await button("Hide import setup").click();
		const disclosure = page.getByText("Human Feedback", { exact: true });
		await expect(disclosure).toBeVisible();
		const editor = page.getByRole("textbox", { name: "Requirement feedback" });
		if (!(await editor.isVisible())) await disclosure.click();
		await editor.fill(feedback);
		await page.getByRole("button", { name: /Implement Changes/i }).click();
	};

	await button("Open settings").click();
	await page.getByRole("spinbutton", { name: "Approval threshold", exact: true }).first().fill("87");
	await button("Close settings dialog").click();
	await button("Import requirements").click();
	if (inputsWorkspace) {
		await paste.check();
		await page.getByLabel("Requirements text", { exact: true }).fill(draft);
	} else await page.getByLabel("Requirements file", { exact: true }).setInputFiles(upload);
	await submitFeedback();
	await expect(
		page.locator(".feedback-section").getByRole("alert").filter({ hasText: "The requirements preview could not be confirmed" })
	).toBeVisible();
	expect(extractions).toHaveLength(2);

	// Retry from an empty source selection after dropping the file or switching away from the paste.
	if (inputsWorkspace) {
		await page.getByRole("navigation", { name: "Project workspaces" }).getByRole("link", { name: "Inputs", exact: true }).click();
	} else {
		await button("Import requirements").click();
		await paste.check();
	}
	await page.getByRole("radio", { name: "File upload", exact: true }).check();
	await expect(button("Parse Requirements")).toBeDisabled();
	await submitFeedback();
	await expect(page.getByRole("heading", { name: "Compare incoming requirements" })).toBeVisible();
	const { id, body } = extractions[0];
	expect(id).toBeTruthy();
	expect(extractions).toEqual(Array(3).fill(extractions[0]));
	expect(body).not.toContain('name="file"');
	expect(body).not.toContain(draft);
	expect(body).toContain(`name="project_id"\r\n\r\n${ID}\r\n`);
	expect(body).toContain('name="base_project_revision"\r\n\r\n7\r\n');
	expect(body).toContain('name="workflow_settings"\r\n\r\n{"approval_threshold":87}\r\n');
	expect(body).toContain(`name="feedback"\r\n\r\n${feedback}\r\n`);
	expect(body).toContain(`name="existing_requirements"\r\n\r\n${JSON.stringify(originals)}\r\n`);

	await button("Cancel import").click();
	await button("Import requirements").click();
	if (inputsWorkspace) await paste.check();
	else await page.getByLabel("Requirements file", { exact: true }).setInputFiles(upload);
	await button("Parse Requirements").click();
	await expect(page.getByRole("heading", { name: "Compare incoming requirements" })).toBeVisible();
	expect(extractions).toHaveLength(4);
	expect(extractions[3].id).not.toBe(id);
	expect(extractions[3].body).toContain(`name="file"; filename="${inputsWorkspace ? "pasted-requirements.md" : upload.name}"`);
	expect(extractions[3].body).toContain(draft);
	expect(extractions[3].body).not.toContain('name="feedback"');
});

for (const [connector, sourceLabel, buttonLabel, selector] of [
	["jira", "JIRA Cloud", "Import QA-416", { epic_key: "QA-416" }],
	["azure-devops", "Azure DevOps", "Import #416", { project: "QA Project", work_item_id: 416 }],
]) {
	test(`${sourceLabel} retries an uncertain reviewed import with the same selection and request ID`, { tag: "@p1" }, async ({ page }) => {
		const state = await setup(page, { connector, extractionInterruption: "repeated-transport" });
		await page.getByRole("button", { name: "Import requirements", exact: true }).click();
		await page.getByRole("radio", { name: sourceLabel, exact: true }).check();
		await page.locator("#requirement-import-setup").getByRole("button", { name: "Search", exact: true }).click();
		const importButton = page.getByRole("button", { name: buttonLabel, exact: true });
		await importButton.click();
		await expect(page.getByRole("alert").filter({ hasText: "The requirements preview could not be confirmed" })).toBeVisible();
		expect(state.extractions).toHaveLength(2);
		await importButton.click();
		await expect(page.getByRole("heading", { name: "Compare incoming requirements" })).toBeFocused();
		expect(state.extractions[0].id).toBeTruthy();
		expect(state.extractions[0].body).toMatchObject({
			...selector,
			include_children: true,
			import_mode: "review",
			base_project_revision: 7,
		});
		expect(state.extractions).toEqual(Array(3).fill(state.extractions[0]));
		expect(state.applies).toHaveLength(0);
		expect(state.getProject().current_snapshots.requirements.payload.requirements).toHaveLength(8);
	});
}

test("comparison displays verified original IDs and quotes before applying", async ({ page }) => {
	await setup(page, {
		candidates: [
			{
				...incoming[0],
				requirement: {
					...incoming[0].requirement,
					sources: [
						{
							source_id: "room-document",
							source_version: "room-v1",
							label: "rooms.md",
							original_requirement_ids: ["ROOM-101"],
							source_section: "Lines 6-6",
							excerpt: "Attendees must be a whole number from 1 to 8.",
							excerpt_verified: true,
						},
					],
				},
			},
		],
	});
	await stage(page);
	await openIncoming(page);
	await page.getByText("Source evidence and suggested matches", { exact: true }).click();
	await expect(page.getByText("Original IDs: ROOM-101", { exact: true })).toBeVisible();
	await expect(page.locator("blockquote").filter({ hasText: "Attendees must be a whole number from 1 to 8." })).toBeVisible();
	await expect(workbench(page)).toBeHidden();
});

test("shows claimed and omitted ranges with their source group before a reviewer decides", { tag: "@p1" }, async ({ page }) => {
	const source = { source_label: "rooms.md", original_requirement_ids: ["ROOM-101"], source_section: "Lines 6-6" };
	const text = "The system shall confirm a booking with 1 to 6 attendees.";
	const state = await setup(page, {
		candidates: [{ ...incoming[0], requirement: { ...incoming[0].requirement, text }, classification: "needs_decision" }],
		sourceName: "rooms.md",
		sourceEvidenceFindings: [
			{ ...source, kind: "unverified_range", requirement_id: "REQ-001", excerpt: "between 1 and 6 inclusive" },
			{ ...source, kind: "uncovered_range", excerpt: "Attendees must be a whole number from 1 to 6 inclusive." },
		],
	});
	await page.setViewportSize({ width: 390, height: 844 });
	await stage(page);
	const findings = page.getByRole("region", { name: "Numeric source evidence needs review" });
	await expect(findings.getByRole("listitem").filter({ hasText: "Range absent from the incoming quotation" })).toContainText(
		"Incoming REQ-001 · rooms.md · ROOM-101"
	);
	await expect(findings.getByRole("listitem").filter({ hasText: "Source range missing from verified extraction" })).toContainText(
		"Attendees must be a whole number from 1 to 6 inclusive."
	);
	await openIncoming(page, text);
	await expect(page.getByLabel("Decision for incoming-1")).toHaveValue("");
	await expect(page.getByRole("button", { name: "Apply reviewed changes" })).toBeDisabled();
	expect(state.applies).toHaveLength(0);
});

test("a verified source suggestion previews the prior requirement and still needs an explicit choice", { tag: "@p1" }, async ({ page }) => {
	const prior = originals[1];
	const revisedText = "A task can be archived by its owner after completion.";
	const state = await setup(page, {
		candidates: [
			{
				...incoming[0],
				requirement: { ...incoming[0].requirement, text: revisedText, source_system: "file" },
				classification: "needs_decision",
				reason: "Verified original IDs suggest a match. Compare the requirements and choose a decision.",
				suggestions: [
					{ requirement_uid: prior.requirement_uid, reason: "Verified source reference", verified_original_ids: ["TASK-20"] },
					{ requirement_uid: originals[0].requirement_uid, reason: "Similar wording" },
				],
			},
		],
	});
	await stage(page);
	await openIncoming(page, revisedText);
	const apply = page.getByRole("button", { name: "Apply reviewed changes", exact: true });
	const decision = page.getByLabel("Decision for incoming-1", { exact: true });
	const sourceOptions = decision.locator('optgroup[label="Verified source matches"] option');
	await expect(page.getByRole("heading", { name: `Suggested current requirement · ${prior.id}`, exact: true })).toBeVisible();
	await expect(page.getByText(prior.text, { exact: true })).toBeVisible();
	await expect(page.getByText("Verified original IDs: TASK-20", { exact: true })).toBeVisible();
	await expect(sourceOptions).toHaveCount(1);
	await expect(sourceOptions).toHaveAttribute("value", prior.requirement_uid);
	await expect(decision.locator(`:scope > option[value="${originals[0].requirement_uid}"]`)).toHaveCount(1);
	await expect(decision).toHaveValue("");
	await expect(apply).toBeDisabled();
	await decision.selectOption(prior.requirement_uid);
	await expect(page.getByRole("heading", { name: `Current requirement · ${prior.id}`, exact: true })).toBeVisible();
	await apply.click();
	await expect(workbench(page)).toBeVisible();
	expect(state.applies[0].decisions).toEqual([
		{ candidate_id: "incoming-1", action: "update", target_requirement_uid: prior.requirement_uid },
	]);
	expect(state.getProject().current_snapshots.requirements.payload.requirements.find((item) => item.id === prior.id)).toMatchObject({
		requirement_uid: prior.requirement_uid,
		text: revisedText,
		content_version: 2,
		review_status: "Needs Review",
	});
});

test("stages eight plus two, applies ten, and retains IDs and approvals after reload", { tag: "@p1" }, async ({ page }) => {
	const state = await setup(page);
	await stage(page);
	await expect(workbench(page)).toBeHidden();
	expect(state.getProject().current_snapshots.requirements.payload.requirements).toHaveLength(8);
	await expect(page.getByText("2 added · 0 updated · 0 retired · 10 active requirements", { exact: true })).toBeVisible();
	await page.getByRole("button", { name: "Apply reviewed changes" }).click();
	await expect(workbench(page).getByRole("row")).toHaveCount(11);
	await expect(page.getByRole("heading", { name: "Requirement Review Workbench" })).toBeFocused();
	await expect(page.getByRole("button", { name: "Import requirements", exact: true })).toHaveAttribute("aria-expanded", "false");
	await openRequirement(page, "REQ-001");
	await expect(page.getByLabel("Review status for REQ-001", { exact: true })).toHaveValue("Approved");
	await openRequirement(page, "REQ-009");
	await expect(page.getByLabel("Review status for REQ-009", { exact: true })).toHaveValue("Needs Review");
	expect(state.applies[0].update_scope).toEqual([]);
	expect(state.getProject().stage_state.test_cases.stale).toBeTruthy();
	expect(state.getProject().current_snapshots.test_cases.payload.test_cases).toHaveLength(1);
	await expect.poll(() => state.guidanceReads.includes(8) && state.summaryReads.includes(8)).toBe(true);
	await page.getByRole("link", { name: "Overview", exact: true }).click();
	await expect(page.getByLabel("Contextual task").getByRole("heading", { name: "Review Requirements" })).toBeVisible();
	await page.getByRole("button", { name: "Open Requirements", exact: true }).click();

	await page.reload();
	await expect(workbench(page).getByRole("row")).toHaveCount(11);
});

test("cross-source update requires resolving ambiguity and retains requirement ID", async ({ page }) => {
	const candidates = [
		{
			...incoming[0],
			classification: "needs_decision",
			reason: "Possible cross-source revision",
			suggestions: [{ requirement_uid: "original-1", reason: "Same behavior with a changed constraint" }],
		},
	];
	await setup(page, { candidates });
	await stage(page);
	await expect(page.getByRole("button", { name: "Apply reviewed changes" })).toBeDisabled();
	await openIncoming(page);
	await page.getByLabel("Decision for incoming-1").selectOption("original-1");
	await expect(page.getByText("0 added · 1 updated · 0 retired · 8 active requirements", { exact: true })).toBeVisible();
	await page.getByRole("button", { name: "Apply reviewed changes" }).click();
	await expect(workbench(page).getByRole("row")).toHaveCount(9);
	await openRequirement(page, "REQ-001");
	await expect(page.getByLabel("Review status for REQ-001", { exact: true })).toHaveValue("Needs Review");
});

test("retirement is confined to selected scope and requires confirming the list", async ({ page }) => {
	const state = await setup(page);
	await stage(page);
	const apply = page.getByRole("button", { name: "Apply reviewed changes" });
	await expect(apply).toHaveAccessibleDescription("Add 2 · Update 0 · Retire 0");
	await openIncoming(page);
	await page.getByLabel("Decision for incoming-1").selectOption("original-4");
	await expect(apply).toHaveAccessibleDescription("Add 1 · Update 1 · Retire 0");
	await page.getByText("Replacement scope (0 existing requirements)", { exact: true }).click();
	const scope = page.locator(".import-scope");
	await scope.getByRole("checkbox").nth(0).check();
	await scope.getByRole("checkbox").nth(1).check();
	await expect(page.getByRole("heading", { name: "Retiring (2)" })).toBeVisible();
	await expect(apply).toHaveAccessibleDescription("Add 1 · Update 1 · Retire 2");
	await expect(apply).toBeDisabled();
	await page.getByRole("checkbox", { name: /Retire these 2 requirements/ }).check();
	await apply.click();
	await expect(page.getByText("Retired requirements (2)", { exact: true })).toBeVisible();
	await openRequirement(page, "REQ-003");
	await expect(page.getByLabel("Review status for REQ-003", { exact: true })).toHaveValue("Approved");
	expect(state.applies[0]).toMatchObject({
		update_scope: ["original-1", "original-2"],
		confirm_retirements: true,
		decisions: [
			{ action: "update", target_requirement_uid: "original-4" },
			{ action: "add", target_requirement_uid: null },
		],
	});
	expect(state.getProject().current_snapshots.requirements.payload.import_changes).toMatchObject({ added: 1, updated: 1, retired: 2 });
});

test("retains the source write for new evidence on the same version, and skips it for a skipped row", async ({ page }) => {
	const saved = originals[0];
	const state = await setup(page, {
		candidates: [
			{
				...incoming[0],
				classification: "unchanged",
				target_requirement_uid: saved.requirement_uid,
				requirement: { ...saved, sources: [{ ...saved.sources[0], source_section: "Appendix" }] },
			},
		],
	});
	await stage(page);
	await expect(page.getByRole("button", { name: "Save source evidence" })).toHaveAccessibleDescription(/new revision.*keeps approvals/);
	await openIncoming(page, saved.text);
	await page.getByLabel("Decision for incoming-1").selectOption("skip");
	await page.getByRole("button", { name: "Finish without changes" }).click();
	await expect(workbench(page)).toBeVisible();
	expect(state.applies).toHaveLength(0);
});

test("explains the optional revision when a connector generates the reference on apply", async ({ page }) => {
	const state = await setup(page, {
		candidates: [
			{
				...incoming[0],
				classification: "unchanged",
				target_requirement_uid: originals[0].requirement_uid,
				requirement: { ...incoming[0].requirement, text: originals[0].text },
			},
		],
	});
	await stage(page);
	await expect(page.getByRole("button", { name: "Apply reviewed changes" })).toHaveAccessibleDescription(
		/new revision with any new source evidence/
	);
	await page.getByRole("button", { name: "Cancel import" }).click();
	await expect(workbench(page)).toBeVisible();
	expect(state.applies).toHaveLength(0);
});

test("cancel preserves baseline and removes pending import", async ({ page }) => {
	const state = await setup(page);
	await stage(page);
	await page.getByRole("button", { name: "Cancel import" }).click();
	await expect(page.getByRole("heading", { name: "Compare incoming requirements" })).not.toBeVisible();
	await expect(workbench(page).getByRole("row")).toHaveCount(9);
	await expect(page.getByRole("button", { name: "Import requirements", exact: true })).toBeFocused();
	expect(state.applies).toHaveLength(0);
	await page.reload();
	await expect(page.getByRole("button", { name: /^Review import:/ })).toHaveCount(0);
});

test("failed apply keeps comparison and reuses retry identity", async ({ page }) => {
	const state = await setup(page, { failedApply: true });
	await stage(page);
	await openIncoming(page);
	await page.getByLabel("Decision for incoming-1").selectOption("skip");
	await page.getByRole("button", { name: "Apply reviewed changes" }).click();
	await expect(page.getByRole("alert")).toContainText("Temporary apply failure");
	await expect(page.getByLabel("Decision for incoming-1")).toHaveValue("skip");
	expect(state.getProject().current_snapshots.requirements.payload.requirements).toHaveLength(8);
	await page.getByRole("button", { name: "Apply reviewed changes" }).click();
	await expect(workbench(page).getByRole("row")).toHaveCount(10);
	expect(state.applies[0].idempotency_key).toEqual(state.applies[1].idempotency_key);
});

test("stale saved previews cannot apply", { tag: "@p1" }, async ({ page }) => {
	await setup(page, { revision: 8, pendingOnLoad: true });
	await page.getByRole("button", { name: "Review import: TX-6" }).click();
	await expect(page.getByRole("alert")).toContainText("Project changed");
	await expect(page.getByRole("button", { name: "Apply reviewed changes" })).toBeDisabled();
});

test("renewed comparison refreshes the baseline revision after a conflict", async ({ page }) => {
	const state = await setup(page);
	await stage(page);
	await page.route(`**/projects/${ID}/requirement-imports/import-1/compare`, (route) => {
		state.getProject().current_revision = 8;
		return route.fulfill({ json: { ...state.preview, import_id: "import-2", base_project_revision: 8 } });
	});
	await page.getByRole("button", { name: "Compare again" }).click();
	await expect(page.getByText("TX-6 · Revision 8", { exact: true })).toBeVisible();
	await expect(page.getByRole("button", { name: "Apply reviewed changes" })).toBeEnabled();
	await expect(page.getByText("Project changed after this comparison. Compare again before applying.", { exact: true })).toHaveCount(0);
});

async function compareAfterSkip(page, recomparedCandidates) {
	const inputsWorkspace = process.env.E2E_PROJECT_WORKSPACES_V2 === "true";
	const state = await setup(page, { inputsWorkspace, recomparedCandidates });
	await stage(page);
	await openIncoming(page, incoming[1].requirement.text);
	await page.getByLabel("Decision for incoming-2", { exact: true }).selectOption("skip");
	const compare = page.getByRole("button", { name: "Compare again" });
	await compare.click();
	await expect(compare).toBeEnabled();
	return state;
}

test("Compare again preserves a skip across reordered candidates with new IDs", async ({ page }) => {
	const state = await compareAfterSkip(page, [
		{ ...incoming[1], candidate_id: "revised-1" },
		{ ...incoming[0], candidate_id: "revised-2" },
	]);
	await openIncoming(page, incoming[1].requirement.text);
	await expect(page.getByLabel("Decision for revised-1", { exact: true })).toHaveValue("skip");
	await page.getByRole("button", { name: "Apply reviewed changes" }).click();
	await expect(page.getByRole("heading", { name: "Compare incoming requirements" })).toBeHidden();
	expect(state.applies).toEqual([
		{
			base_project_revision: 7,
			decisions: [
				{ candidate_id: "revised-1", action: "skip", target_requirement_uid: null },
				{ candidate_id: "revised-2", action: "add", target_requirement_uid: null },
			],
			update_scope: [],
			confirm_retirements: false,
			idempotency_key: expect.any(String),
		},
	]);
	expect(state.getProject().current_snapshots.requirements.payload.requirements.map((row) => row.text)).toEqual([
		...originals.map((row) => row.text),
		incoming[0].requirement.text,
	]);
});

for (const [kind, replacements] of [
	["changed", [{ ...incoming[1], requirement: { ...incoming[1].requirement, text: "The reader displays alphabetical navigation." } }]],
	["ambiguous", [incoming[1], incoming[1]]],
]) {
	test(`Compare again requires new decisions for ${kind} matches and allows cancellation`, async ({ page }) => {
		const uncertain = replacements.map((candidate, i) => ({ ...candidate, candidate_id: `uncertain-${i}` }));
		const state = await compareAfterSkip(page, [incoming[0], ...uncertain]);
		const apply = page.getByRole("button", { name: "Apply reviewed changes" });
		await expect(apply).toBeDisabled();
		await page.getByLabel("Filter import changes").selectOption("needs_decision");
		const rows = page.locator(".import-candidate-row");
		await expect(rows).toHaveCount(uncertain.length);
		for (const [index, candidate] of uncertain.entries()) {
			await rows.first().getByRole("button").click();
			const decision = page.getByLabel(`Decision for ${candidate.candidate_id}`, { exact: true });
			await expect(decision).toHaveValue("");
			await expect(apply).toBeDisabled();
			if (index === 0) await decision.selectOption("skip");
		}
		if (uncertain.length === 1) await expect(apply).toBeEnabled();
		else await expect(apply).toBeDisabled();
		await page.getByRole("button", { name: "Cancel import" }).click();
		await expect(page.getByRole("heading", { name: "Compare incoming requirements" })).toBeHidden();
		await expect(page.getByRole("button", { name: /^Review import:/ })).toHaveCount(0);
		expect(state.applies).toEqual([]);
		expect(state.getProject().current_snapshots.requirements.payload.requirements).toEqual(originals);
	});
}

test(
	"a dropped Compare again response replays the sole pending successor without changing approved scope",
	{ tag: "@p1" },
	async ({ page }, testInfo) => {
		const revisedText = "The system shall preserve the approved revised task behavior.";
		const revisedSource = {
			...originals[0].sources[0],
			source_version: "v2",
			excerpt: revisedText,
			excerpt_verified: true,
			original_requirement_ids: ["TASK-01"],
		};
		const currentRequirements = [
			{ ...originals[0], text: revisedText, content_version: 2, sources: [revisedSource] },
			...originals.slice(1),
		];
		const inputsWorkspace = process.env.E2E_PROJECT_WORKSPACES_V2 === "true";
		const state = await setup(page, { revision: 8, currentRequirements, pendingOnLoad: true, inputsWorkspace });
		const baseline = structuredClone(state.getProject());
		const root = `/projects/${ID}/requirement-imports`;
		const comparePath = `${root}/import-1/compare`;
		const warning = "Compared saved evidence without another model request. Review unmatched requirements manually.";
		const successor = {
			...state.preview,
			import_id: "import-2",
			base_project_revision: 8,
			current_requirements: currentRequirements,
			warnings: [warning],
		};
		let pending = state.preview;
		const writes = [];
		page.on("request", (request) => {
			if (["fetch", "xhr"].includes(request.resourceType()) && !["GET", "HEAD", "OPTIONS"].includes(request.method())) {
				writes.push(`${request.method()} ${new URL(request.url()).pathname}`);
			}
		});
		await page.route(`**${root}`, (route) => route.fulfill({ json: [pending] }));
		await page.route(`**${comparePath}`, (route) => {
			expect(route.request().method()).toBe("POST");
			expect(route.request().postData()).toBeNull();
			if (pending === state.preview) {
				pending = successor;
				return route.abort("failed");
			}
			return route.fulfill({ json: successor });
		});
		const review = page.getByRole("button", { name: "Review import: TX-6", exact: true });
		const comparison = page.getByRole("region", { name: "Compare incoming requirements" });
		const compareAgain = comparison.getByRole("button", { name: "Compare again" });
		const apply = comparison.getByRole("button", { name: "Apply reviewed changes" });
		await review.click();
		await expect(comparison.getByText("TX-6 · Revision 7", { exact: true })).toBeVisible();
		await expect(comparison.getByRole("alert")).toContainText("Project changed after this comparison");
		await expect(apply).toBeDisabled();
		expect(writes).toEqual([]);
		await compareAgain.click();
		await expect(comparison.getByRole("alert")).toContainText("Failed to fetch");
		await expect(comparison.getByText("TX-6 · Revision 7", { exact: true })).toBeVisible();
		await expect(apply).toBeDisabled();
		await expect(compareAgain).toBeEnabled();
		expect(writes).toEqual([`POST ${comparePath}`]);
		await page.screenshot({ path: testInfo.outputPath("stale-comparison-after-response-loss.png"), fullPage: true });
		await compareAgain.click();
		await expect(comparison.getByText("TX-6 · Revision 8", { exact: true })).toBeVisible();
		await expect(comparison.getByText(warning, { exact: true })).toBeVisible();
		await expect(apply).toBeEnabled();

		await page.reload();
		await expect(review).toHaveCount(1);
		await expect(page.getByText(/^Pending imports \(\d+\)$/)).toHaveCount(0);
		await expect(comparison).toHaveCount(0);
		const workspaceNav = page.getByRole("navigation", { name: "Project workspaces" });
		if (inputsWorkspace) await workspaceNav.getByRole("link", { name: "Review", exact: true }).click();
		await openRequirement(page, "REQ-001");
		await expect(workbench(page).getByRole("button", { name: `Review REQ-001: ${revisedText}` })).toBeVisible();
		await expect(page.getByLabel("Review status for REQ-001", { exact: true })).toHaveValue("Approved");
		await workbench(page).getByText("Source evidence (1)", { exact: true }).click();
		await expect(workbench(page).getByText("Original IDs: TASK-01", { exact: true })).toBeVisible();
		await expect(workbench(page).getByText(revisedSource.label, { exact: true })).toBeVisible();
		if (inputsWorkspace) await workspaceNav.getByRole("link", { name: "Inputs", exact: true }).click();
		await review.click();
		await expect(comparison.getByText("TX-6 · Revision 8", { exact: true })).toBeVisible();
		await expect(comparison.getByText(warning, { exact: true })).toBeVisible();
		await expect(apply).toBeEnabled();
		expect(writes).toEqual([`POST ${comparePath}`, `POST ${comparePath}`]);
		expect(state.extractions).toEqual([]);
		expect(state.applies).toEqual([]);
		expect(state.getProject()).toEqual(baseline);
		await page.screenshot({ path: testInfo.outputPath("recovered-comparison.png"), fullPage: true });
	}
);

test("comparison works on narrow screens and passes focused accessibility checks", async ({ page }) => {
	await page.setViewportSize({ width: 390, height: 844 });
	await setup(page, {
		candidates: [
			incoming[0],
			{
				...incoming[1],
				classification: "needs_decision",
				suggestions: [{ requirement_uid: "original-2", reason: "Verified source reference", verified_original_ids: ["TASK-20"] }],
			},
		],
	});
	await stage(page);
	const comparison = page.getByRole("region", { name: "Compare incoming requirements" });
	const filter = page.getByLabel("Filter import changes");
	await filter.selectOption("new");
	await expect(comparison.getByRole("row")).toHaveCount(2);
	await filter.selectOption("needs_decision");
	await openIncoming(page, incoming[1].requirement.text);
	await expect(page.getByText("Verified original IDs: TASK-20", { exact: true })).toBeVisible();
	const box = await comparison.boundingBox();
	expect(box.width).toBeLessThanOrEqual(390);
	const results = await new AxeBuilder({ page }).include(".requirement-import-review").analyze();
	expect(results.violations).toEqual([]);
});

test("four Low Stock changes and Apply fit on a laptop", { tag: "@p1" }, async ({ page }) => {
	await page.setViewportSize({ width: 1366, height: 768 });
	const texts = [
		"The system shall display a Low stock badge on the inventory dashboard for any item whose available quantity is strictly below the reorder threshold of 10 units.",
		"The system shall not display a Low stock badge on the inventory dashboard when an item's available quantity is equal to 10 units.",
		"The system shall filter the inventory dashboard to show only low stock items and hide items with available quantity at or above the threshold when the user selects the Low stock filter.",
		"Clearing the Low stock filter shall restore all inventory items.",
	];
	await setup(page, {
		emptyBaseline: true,
		sourceName: "pasted-requirements.md",
		candidates: texts.map((text, index) => ({
			...incoming[0],
			candidate_id: `stock-${index + 1}`,
			requirement: { id: `STOCK-${index + 1}`, text },
		})),
	});
	await expect(page.getByRole("button", { name: "Hide import setup" })).toHaveAttribute("aria-expanded", "true");
	await stage(page);
	const rows = page.locator(".import-candidate-row");
	await expect(rows).toHaveCount(4);
	await expect.poll(async () => (await rows.first().boundingBox()).y).toBeLessThanOrEqual(240);
	for (const row of await rows.all()) await expect(row).toBeInViewport({ ratio: 1 });
	const apply = page.getByRole("button", { name: "Apply reviewed changes" });
	await expect(apply).toBeInViewport({ ratio: 1 });
	await expect(apply).toBeEnabled();
	await page.getByRole("button", { name: "Cancel import" }).click();
	await expect(page.getByRole("button", { name: "Hide import setup" })).toBeFocused();
	await expect(page.getByRole("heading", { name: "Upload Requirements" })).toBeVisible();
});

test("a server-detected stale import requires a new comparison", async ({ page }) => {
	const state = await setup(page);
	await stage(page);
	let attempts = 0;
	await page.route(`**/projects/${ID}/requirement-imports/import-1/apply`, (route) => {
		attempts++;
		return route.fulfill({
			status: 409,
			json: { detail: { code: "stale_import", message: "Project changed. Compare the import again before applying." } },
		});
	});
	const apply = page.getByRole("button", { name: "Apply reviewed changes" });
	await apply.click();
	await expect(page.getByRole("alert")).toContainText("Project changed");
	await expect(apply).toBeDisabled();
	expect(attempts).toBe(1);
	await page.route(`**/projects/${ID}/requirement-imports/import-1/compare`, (route) => {
		state.getProject().current_revision = 8;
		return route.fulfill({ json: { ...state.preview, import_id: "import-2", base_project_revision: 8 } });
	});
	await page.getByRole("button", { name: "Compare again" }).click();
	await expect(apply).toBeEnabled();
});

test("sticky import controls leave the keyboard-focused candidate visible", async ({ page }) => {
	await page.setViewportSize({ width: 1366, height: 768 });
	const candidates = Array.from({ length: 24 }, (_, index) => ({
		...incoming[0],
		candidate_id: `incoming-${index + 1}`,
		requirement: { id: `STOCK-${index + 1}`, text: `Update the inventory threshold for location ${index + 1}.` },
	}));
	await setup(page, { candidates });
	await stage(page);
	const apply = page.getByRole("button", { name: "Apply reviewed changes" });
	await expect(apply).toBeInViewport({ ratio: 1 });
	const candidatesTable = page.getByRole("region", { name: "Incoming requirement changes" });
	await candidatesTable.focus();
	for (let index = 0; index < 17; index++) await page.keyboard.press("Tab");
	const target = candidatesTable.getByRole("button").nth(16);
	await expect(target).toBeFocused();
	await expect(apply).toBeInViewport({ ratio: 1 });
	const actions = page.locator(".import-apply-bar");
	await expect
		.poll(async () => {
			const [row, bar] = await Promise.all([target.boundingBox(), actions.boundingBox()]);
			return row.y + row.height <= bar.y;
		})
		.toBe(true);
});
