import { expect, test } from "@playwright/test";
import { seedAuthenticatedSession } from "./support/auth.js";
import { expectNoDocumentOverflow } from "./support/layout.js";
import { openQaProjectByName } from "./support/projects.js";
import { installUseCaseReviewApi, USE_CASE_PROJECT_ID, useCaseProjectFixture, useCaseSnapshotFixture } from "./support/use-case-review.js";

const root = `/projects/${USE_CASE_PROJECT_ID}`;
const rows = [
	{ id: "REQ-101", text: "Customers can complete express checkout with a saved payment method." },
	{ id: "REQ-202", text: "High-value purchases require approval from a checkout supervisor." },
].map((requirement, index) => ({
	...requirement,
	requirement_uid: `checkout-${index + 1}`,
	review_status: "Needs Review",
	content_version: 1,
	lifecycle_status: "active",
	source_system: "file",
	sources: [
		{
			source_id: "checkout-doc",
			source_version: "v1",
			label: "pasted-requirements.md",
			original_requirement_ids: [`CHECKOUT-${index + 1}`],
			excerpt: requirement.text,
			excerpt_verified: true,
		},
	],
}));

const source = rows.map(({ text }) => text).join("\n");
const uploadName = "checkout-policy.md";
const uploadOriginalId = "PAYMENT-POLICY-07";
const uploadText = `## ${uploadOriginalId}\n${rows[0].text}\n`;
const uploadedRequirement = {
	...rows[0],
	id: "REQ-007",
	requirement_uid: "incoming-policy-7",
	sources: [
		{
			source_id: "checkout-policy",
			source_version: "policy-v1",
			label: uploadName,
			original_requirement_ids: [uploadOriginalId],
			source_section: "Lines 2-2",
			excerpt: rows[0].text,
			excerpt_verified: true,
		},
	],
};
const notes = "  Use a synthetic saved card.\nKeep the checkout account isolated.  ";
const target = "https://checkout.example.test";
const objective = "Prioritize confirmation behavior after a saved-card retry.";
const question = "What purchase amount requires supervisor approval?";
const reason = "The policy owner needs to confirm the threshold.";
const answer = "Purchases above USD 600 require approval from a checkout supervisor.";
const workspace = (page, name) => page.getByRole("navigation", { name: "Project workspaces" }).getByRole("link", { name, exact: true });
const heading = (page, name) => page.getByRole("heading", { name, exact: true });
const button = (page, name) => page.getByRole("button", { name, exact: true });
const notesInput = (page) => page.getByRole("textbox", { name: "Context notes", exact: true });
const comparison = (page) => page.getByRole("region", { name: "Compare incoming requirements", exact: true });

function saveSnapshot(project, stage, payload, { approved = false, stale = false } = {}) {
	const version = (project.current_snapshots[stage]?.version || 0) + 1;
	const snapshotId = `checkout-${stage}-${version}`;
	project.current_snapshots[stage] = { snapshot_id: snapshotId, stage, version, payload, approved };
	project.stage_state[stage] = { current_snapshot_id: snapshotId, version, approved, stale };
	return snapshotId;
}

async function fixture(page, { existing = false, failInitialContextSave = true, failFirstDeferral = false } = {}) {
	const initialProject = useCaseProjectFixture({ current_revision: 0, current_snapshots: {}, stage_state: {} });
	if (existing) {
		saveSnapshot(
			initialProject,
			"requirements",
			{ requirements: rows.map((row) => ({ ...row, review_status: "Approved" })) },
			{ approved: true }
		);
		initialProject.current_revision++;
	}
	const writes = [];
	const errors = [];
	const contextInputs = [];
	let pending = null;
	let finding = null;
	let imports = 0;
	page.on("pageerror", (error) => errors.push(error.message));
	page.on("console", (message) => {
		if (message.type() === "error" && /same key|unique.*key/i.test(message.text())) errors.push(message.text());
	});
	page.on("request", (request) => {
		if (["fetch", "xhr"].includes(request.resourceType()) && !["GET", "OPTIONS", "HEAD"].includes(request.method()))
			writes.push(`${request.method()} ${new URL(request.url()).pathname}`);
	});
	await page.route("**/*", (route) => {
		if (!["fetch", "xhr"].includes(route.request().resourceType())) return route.fallback();
		if (new URL(route.request().url()).pathname.endsWith("/knowledge")) {
			return route.fulfill({ json: { entries: [], skills: [], features: {}, revision: "0" } });
		}
		return route.fulfill({ status: 404, json: { detail: "No fixture for this optional endpoint." } });
	});
	const api = await installUseCaseReviewApi(page, { initialProject });
	const update = (change) => {
		const project = api.getProject();
		project.current_revision++;
		change(project);
		api.setProject(project);
		return project;
	};
	await page.route(`**${root}/requirement-imports`, (route) => route.fulfill({ json: pending ? [pending] : [] }));
	const stageComparison = (sourceName, incomingRows) => {
		const project = api.getProject();
		const baseline = project.current_snapshots.requirements?.payload.requirements || [];
		return {
			import_id: `import-${++imports}`,
			project_id: project.project_id,
			base_project_revision: project.current_revision,
			source_name: sourceName,
			operation: "requirements.parse",
			status: "pending",
			current_requirements: baseline,
			candidates: incomingRows.map((requirement, index) => {
				const unchanged = baseline.find(({ text }) => text === requirement.text);
				return {
					candidate_id: `candidate-${index + 1}`,
					requirement,
					classification: unchanged ? "unchanged" : "new",
					target_requirement_uid: unchanged?.requirement_uid || null,
					suggestions: [],
					reason: unchanged ? "Exact content match." : "New requirement.",
				};
			}),
			recovery_snapshot_ids: [],
			suggested_update_scope: [],
			counts: {},
			warnings: [],
		};
	};
	await page.route("**/requirements/parse", (route) => {
		const body = route.request().postData();
		const uploaded = body.includes(`filename="${uploadName}"`);
		const name = uploaded ? uploadName : "pasted-requirements.md";
		expect(body).toContain(`filename="${name}"`);
		expect(body).toContain('name="import_mode"\r\n\r\nreview');
		expect(body).toContain(uploaded ? uploadText : source);
		pending = stageComparison(name, uploaded ? [uploadedRequirement] : rows);
		return route.fulfill({ json: pending });
	});
	await page.route(`**${root}/requirement-imports/*`, (route) => {
		expect(route.request().method()).toBe("DELETE");
		expect(new URL(route.request().url()).pathname).toBe(`${root}/requirement-imports/${pending.import_id}`);
		pending = null;
		return route.fulfill({ status: 204 });
	});
	await page.route(`**${root}/requirement-imports/*/compare`, (route) => {
		expect(route.request().method()).toBe("POST");
		expect(new URL(route.request().url()).pathname).toBe(`${root}/requirement-imports/${pending.import_id}/compare`);
		pending = stageComparison(
			pending.source_name,
			pending.candidates.map(({ requirement }) => requirement)
		);
		return route.fulfill({ json: pending });
	});
	await page.route(`**${root}/requirement-imports/*/apply`, (route) => {
		const request = route.request().postDataJSON();
		const existingRows = pending.current_requirements;
		expect(new URL(route.request().url()).pathname).toBe(`${root}/requirement-imports/${pending.import_id}/apply`);
		expect(pending.base_project_revision).toBe(api.getProject().current_revision);
		expect(request).toMatchObject({
			base_project_revision: pending.base_project_revision,
			decisions: pending.candidates.map(({ candidate_id, target_requirement_uid }) => ({
				candidate_id,
				target_requirement_uid,
				action: target_requirement_uid ? "keep" : "add",
			})),
			update_scope: [],
			confirm_retirements: false,
		});
		expect(request.idempotency_key).toBeTruthy();
		const savedSource = (source) => ({ ...source, import_id: pending.import_id });
		const added = pending.candidates
			.filter(({ target_requirement_uid }) => !target_requirement_uid)
			.map(({ requirement }) => ({ ...requirement, sources: requirement.sources.map(savedSource) }));
		const kept = existingRows.map((row) => {
			const match = pending.candidates.find(({ target_requirement_uid }) => target_requirement_uid === row.requirement_uid);
			const additional = (match?.requirement.sources || []).filter(
				(source) =>
					!row.sources.some(({ source_id, source_version }) => source_id === source.source_id && source_version === source.source_version)
			);
			return { ...row, sources: [...row.sources, ...additional.map(savedSource)] };
		});
		const requirements = [...kept, ...added];
		const project = update((current) => {
			saveSnapshot(current, "requirements", {
				requirements,
				import_changes: { added: added.length, updated: 0, retired: 0, active: requirements.length },
			});
			if (current.stage_state.context) current.stage_state.context.stale = true;
		});
		pending = null;
		return route.fulfill({ json: project });
	});
	await page.route("**/requirements/enrich", (route) => {
		const input = route.request().postDataJSON();
		contextInputs.push(input);
		expect(input).toMatchObject({
			project_id: USE_CASE_PROJECT_ID,
			base_project_revision: api.getProject().current_revision,
			app_link: target,
			notes,
			grounded_context: null,
		});
		if (failInitialContextSave && contextInputs.length === 1) {
			return route.fulfill({ status: 503, json: { detail: { code: "context_unavailable", message: "Context service unavailable." } } });
		}
		const artifact = { id: "ART-APP-01", source_type: "app", label: "Application link", url: target, status: "Unavailable" };
		const payload = { ...input, grounded_context: { artifact_sources: [artifact], ui_elements: [], workflows: [] } };
		update((current) => saveSnapshot(current, "context", payload, { approved: true }));
		return route.fulfill({ json: payload });
	});
	await page.route(`**${root}/requirements/reviews`, (route) => {
		const { base_project_revision: revision, reviews } = route.request().postDataJSON();
		expect(revision).toBe(api.getProject().current_revision);
		const reviewed = finding?.status === "accepted" ? rows[1] : rows[0];
		expect(reviews).toEqual([{ requirement_uid: reviewed.requirement_uid, review_status: "Approved", quality_flags: [] }]);
		const project = update((current) => {
			const prior = current.current_snapshots.requirements;
			const requirements = prior.payload.requirements.map((row) =>
				row.requirement_uid === reviewed.requirement_uid ? { ...row, ...reviews[0] } : row
			);
			const approved = requirements.every((row) => row.review_status === "Approved");
			saveSnapshot(current, "requirements", { ...prior.payload, requirements }, { approved });
		});
		return route.fulfill({ json: project });
	});
	await page.route(`**${root}`, (route) => {
		if (route.request().method() !== "PATCH") return route.fallback();
		const input = route.request().postDataJSON();
		expect(input).toEqual({
			base_project_revision: api.getProject().current_revision,
			testing_intent: { objective, risk_emphasis: "edge_cases" },
		});
		return route.fulfill({
			json: update((current) => {
				current.testing_intent = input.testing_intent;
			}),
		});
	});
	const markScope = (current, status, correction) => {
		const prior = current.current_snapshots.requirements;
		return saveSnapshot(current, "requirements", {
			...prior.payload,
			requirements: prior.payload.requirements.map((row) =>
				row.id === rows[1].id
					? {
							...row,
							clarification_status: status,
							clarification_finding_id: "threshold-question",
							review_status: status === "excluded" ? "Rejected" : "Needs Review",
							...(correction ? { text: correction, content_version: row.content_version + 1 } : {}),
						}
					: row
			),
		});
	};
	await page.route(`**${root}/quality-findings`, (route) => {
		if (route.request().method() === "GET") {
			return route.fulfill({ json: { findings: finding ? [finding] : [], project_revision: api.getProject().current_revision } });
		}
		const input = route.request().postDataJSON();
		const original = api.getProject().current_snapshots.requirements.snapshot_id;
		expect(input).toMatchObject({
			base_project_revision: api.getProject().current_revision,
			source_snapshot_id: original,
			category: "ambiguous_requirement",
			summary: question,
			expected_behavior: "Unresolved: a source-backed business decision is required.",
			requirement_ids: [rows[1].id],
		});
		const project = update((current) => {
			finding = {
				...input,
				id: "threshold-question",
				status: "open",
				original_source_snapshot_id: original,
				source_snapshot_id: markScope(current, "open"),
			};
		});
		return route.fulfill({ json: { finding, project_revision: project.current_revision } });
	});
	await page.route(`**${root}/quality-findings/threshold-question`, (route) => {
		const input = route.request().postDataJSON();
		expect(input.base_project_revision).toBe(api.getProject().current_revision);
		expect(input.reason).toBe(reason);
		expect(["defer", "exclude"]).toContain(input.action);
		if (failFirstDeferral && input.action === "defer") {
			failFirstDeferral = false;
			return route.fulfill({ status: 503, json: { detail: "Could not save this deferral." } });
		}
		const status = input.action === "defer" ? "deferred" : "excluded";
		const project = update((current) => {
			finding = { ...finding, status, disposition_reason: reason, source_snapshot_id: markScope(current, status) };
		});
		return route.fulfill({ json: { finding, project_revision: project.current_revision } });
	});
	await page.route(`**${root}/changes/accept`, (route) => {
		const input = route.request().postDataJSON();
		expect(finding.status).toBe("deferred");
		expect(input).toMatchObject({
			base_project_revision: api.getProject().current_revision,
			finding_id: finding.id,
			decision: answer,
			corrections: [{ requirement_id: rows[1].id, previous_text: rows[1].text, text: answer }],
		});
		const project = update((current) => {
			markScope(current, "resolved", input.corrections[0].text);
			finding = { ...finding, status: "accepted", decision: input.decision };
		});
		return route.fulfill({ json: project });
	});
	await seedAuthenticatedSession(page);
	return { ...api, writes, errors, contextInputs };
}

async function addSupervisorQuestion(page) {
	const queue = page.getByRole("region", { name: "Business clarifications", exact: true });
	await queue.getByText("Ask about a missing business rule", { exact: true }).click();
	await queue.getByLabel("Requirement needing clarification").selectOption(rows[1].id);
	await queue.getByLabel("What needs clarification?").fill(question);
	await button(queue, "Add clarification").click();
	await expect(queue).toContainText("REQ-202 · open");
	return queue;
}

async function comparePastedSource(page) {
	const importToggle = button(page, "Import requirements");
	if (await importToggle.isVisible()) await importToggle.click();
	await page.getByRole("radio", { name: "Paste text", exact: true }).check();
	await page.getByLabel("Requirements text", { exact: true }).fill(source);
	await button(page, "Parse Requirements").click();
	await expect(comparison(page)).toBeVisible();
}

async function compareUploadedSource(page) {
	const importToggle = button(page, "Import requirements");
	if (await importToggle.isVisible()) await importToggle.click();
	await page.getByRole("radio", { name: "File upload", exact: true }).check();
	await page.getByLabel("Requirements file", { exact: true }).setInputFiles({
		name: uploadName,
		mimeType: "text/markdown",
		buffer: Buffer.from(uploadText),
	});
	await button(page, "Parse Requirements").click();
	await expect(heading(page, "Compare incoming requirements")).toBeFocused();
}

test("returning from Context requires an explicit file selection before parsing", async ({ page }) => {
	const { getProject, writes, errors } = await fixture(page, { existing: true });
	const baseline = getProject();
	const workspaces = process.env.E2E_PROJECT_WORKSPACES_V2 === "true";
	const path = `${root}/${workspaces ? "inputs" : "requirements"}`;
	await page.goto(path);
	const toggle = button(page, "Import requirements");
	await toggle.click();
	const input = page.getByLabel("Requirements file", { exact: true });
	const parse = button(page, "Parse Requirements");
	await input.setInputFiles({ name: "old.md", mimeType: "text/markdown", buffer: Buffer.from("Superseded rules") });
	await expect(parse).toBeEnabled();
	const sections = page.getByRole("navigation", { name: "Workspace sections" });
	if (workspaces) await sections.getByRole("link", { name: "Context", exact: true }).click();
	else
		await page
			.getByRole("link", { name: /Context/ })
			.first()
			.click();
	await expect(notesInput(page)).toBeVisible();
	if (workspaces) await sections.getByRole("link", { name: "Sources", exact: true }).click();
	else await page.goBack();
	await expect(page).toHaveURL(path);
	if (await toggle.isVisible()) await toggle.click();
	await expect(input).toBeVisible();
	await expect(input).toHaveValue("");
	await expect(parse).toBeDisabled();
	expect(writes).toEqual([]);

	const request = page.waitForRequest("**/requirements/parse");
	await compareUploadedSource(page);
	const body = (await request).postData();
	expect(body).toContain(uploadName);
	expect(body).toContain(uploadText);
	expect(body).not.toContain("Superseded rules");
	expect(body).toContain(`name="project_id"\r\n\r\n${baseline.project_id}\r\n`);
	expect(body).toContain(`name="base_project_revision"\r\n\r\n${baseline.current_revision}\r\n`);
	await button(comparison(page), "Cancel import").click();
	await expect(comparison(page)).toHaveCount(0);
	expect(getProject()).toEqual(baseline);
	expect(errors).toEqual([]);
});

test("pasted requirements recover separately across tabs, parse and clear", async ({ page, context }) => {
	const other = await context.newPage();
	const first = await fixture(page, { existing: true });
	const second = await fixture(other, { existing: true });
	const path = `${root}/${process.env.E2E_PROJECT_WORKSPACES_V2 === "true" ? "inputs" : "requirements"}`;
	const text = (tab) => tab.getByLabel("Requirements text", { exact: true });
	const openPaste = async (tab) => {
		await tab.goto(path);
		await button(tab, "Import requirements").click();
		await tab.getByRole("radio", { name: "Paste text", exact: true }).check();
	};
	const otherSource = "Only managers can refund an order after 30 days.";
	await Promise.all([openPaste(page), openPaste(other)]);
	await text(page).fill(source);
	await text(other).fill(otherSource);
	await Promise.all([openPaste(page), openPaste(other)]);
	await expect(text(page)).toHaveValue(source);
	await expect(text(other)).toHaveValue(otherSource);
	expect([...first.writes, ...second.writes]).toEqual([]);

	const request = page.waitForRequest("**/requirements/parse");
	await button(page, "Parse Requirements").click();
	await expect(comparison(page)).toBeVisible();
	const body = (await request).postData();
	expect(body).toContain(source);
	expect(body).not.toContain(otherSource);
	await button(comparison(page), "Finish without changes").click();
	await expect(comparison(page)).toHaveCount(0);
	await button(page, "Import requirements").click();
	await expect(text(page)).toHaveValue(source);
	await text(page).clear();
	await Promise.all([openPaste(page), openPaste(other)]);
	await expect(text(page)).toHaveValue("");
	await expect(button(page, "Parse Requirements")).toBeDisabled();
	await expect(text(other)).toHaveValue(otherSource);
	const reopened = await context.newPage();
	const third = await fixture(reopened, { existing: true });
	await openPaste(reopened);
	await expect(text(reopened)).toHaveValue(otherSource);
	expect(first.writes).toEqual(["POST /requirements/parse", `DELETE ${root}/requirement-imports/import-1`]);
	expect([...second.writes, ...third.writes, ...first.errors, ...second.errors, ...third.errors]).toEqual([]);
});

test("changing source mode drops the old file and preserves the pasted draft", async ({ page }) => {
	const { writes, errors } = await fixture(page, { existing: true });
	await page.goto(`${root}/${process.env.E2E_PROJECT_WORKSPACES_V2 === "true" ? "inputs" : "requirements"}`);
	await button(page, "Import requirements").click();
	const input = page.getByLabel("Requirements file", { exact: true });
	const parse = button(page, "Parse Requirements");
	const paste = page.getByRole("radio", { name: "Paste text", exact: true });
	const upload = page.getByRole("radio", { name: "File upload", exact: true });
	await input.setInputFiles({ name: "old.md", mimeType: "text/markdown", buffer: Buffer.from("Superseded rules") });
	await expect(parse).toBeEnabled();
	await paste.check();
	await page.getByLabel("Requirements text").fill(source);
	await upload.check();
	await expect(input).toHaveValue("");
	await expect(parse).toBeDisabled();
	await paste.check();
	await expect(page.getByLabel("Requirements text")).toHaveValue(source);
	await upload.check();
	expect(writes).toEqual([]);
	const request = page.waitForRequest("**/requirements/parse");
	await compareUploadedSource(page);
	const body = (await request).postData();
	expect(body).toContain(uploadName);
	expect(body).toContain(uploadText);
	expect(body).not.toContain("Superseded rules");
	expect(writes).toEqual(["POST /requirements/parse"]);
	expect(errors).toEqual([]);
});

test.describe("Intake and scope in the 2.0 workspaces", { tag: "@workspace-only" }, () => {
	test.skip(process.env.E2E_PROJECT_WORKSPACES_V2 !== "true", "Requires VITE_PROJECT_WORKSPACES_V2=true on the frontend");

	test("pastes, compares and prepares context together, then records an explicit scope decision", async ({ page }, testInfo) => {
		await page.setViewportSize({ width: 1440, height: 900 });
		const { getProject, writes, errors, contextInputs } = await fixture(page);
		await page.goto(`${root}/inputs`);
		await expect(heading(page, "Context Inputs")).toBeVisible();
		expect(writes).toEqual([]);

		await comparePastedSource(page);
		await expect(comparison(page)).toContainText("2 added");
		await workspace(page, "Review").press("Enter");
		const pendingNotice = page.getByRole("status").filter({ hasText: "A source comparison is open" });
		await expect(pendingNotice).toBeVisible();
		await expect(heading(page, "Requirement Review Workbench")).toHaveCount(0);
		await pendingNotice.getByRole("link", { name: "Inputs", exact: true }).press("Enter");
		await expect(comparison(page)).toBeVisible();
		expect(getProject().current_snapshots.requirements).toBeUndefined();
		const apply = button(comparison(page), "Apply reviewed changes");
		await expect(apply).toHaveAccessibleDescription(/Add 2 · Update 0 · Retire 0/);
		await apply.click();
		await expect(comparison(page)).toHaveCount(0);
		await expect(button(page, "Review scope")).toBeFocused();
		await expect(page).toHaveURL(`${root}/inputs`);
		await expect(heading(page, "Requirement Review Workbench")).toHaveCount(0);

		await page.getByRole("textbox", { name: "Application link", exact: true }).fill(target);
		await notesInput(page).fill(notes);
		await page.reload();
		await expect(notesInput(page)).toHaveValue(notes);
		await expect(page.getByRole("status").filter({ hasText: "Unsaved context on this device." })).toBeVisible();
		await expect(page.getByRole("textbox", { name: "Application link", exact: true })).toHaveValue(target);
		expect(contextInputs).toHaveLength(0);
		await button(page, "Analyze Context").click();
		await expect(page.getByRole("alert").filter({ hasText: "Context service unavailable." })).toBeVisible();
		await expect(notesInput(page)).toHaveValue(notes);
		expect(getProject().current_snapshots.context).toBeUndefined();
		await button(page, "Analyze Context").click();
		await expect(heading(page, "Saved context evidence")).toBeVisible();
		expect(contextInputs).toHaveLength(2);
		expect(getProject().current_snapshots.context.payload).toMatchObject({ notes, grounded_context: { ui_elements: [] } });
		await expect(page.getByText(/app · Unavailable$/)).toBeVisible();
		await expect(page.getByRole("status").filter({ hasText: "Unsaved context on this device." })).toHaveCount(0);

		const intent = page.getByRole("region", { name: "Testing intent", exact: true });
		const objectiveInput = intent.getByRole("textbox", { name: "Testing objective", exact: true });
		const risk = intent.getByRole("combobox", { name: "Risk emphasis", exact: true });
		await objectiveInput.fill(objective);
		await risk.selectOption("edge_cases");
		await expect(intent).toContainText("Unsaved changes on this device.");
		await page.reload();
		await expect(objectiveInput).toHaveValue(objective);
		await expect(risk).toHaveValue("edge_cases");
		expect(getProject().testing_intent).toBeUndefined();
		await button(intent, "Save testing intent").click();
		await expect(intent).toContainText("Testing intent saved to the project.");
		const savedContext = getProject().current_snapshots.context;
		const savedContextState = getProject().stage_state.context;
		await expectNoDocumentOverflow(page, "Inputs");
		await page.screenshot({ path: testInfo.outputPath("inputs-context-and-intent.png"), fullPage: true });

		await button(page, "Review scope").press("Enter");
		await expect(page).toHaveURL(`${root}/review`);
		await expect(heading(page, "Requirement Review Workbench")).toBeVisible();
		await expect(notesInput(page)).toHaveCount(0);
		await expect(intent).toHaveCount(0);
		await expect(button(page, "Import requirements")).toHaveCount(0);
		expect(getProject().current_snapshots.requirements.payload.requirements.map(({ review_status }) => review_status)).toEqual([
			"Needs Review",
			"Needs Review",
		]);
		await page.getByRole("button", { name: /^Review REQ-101:/ }).click();
		await page.getByText("Source evidence (1)", { exact: true }).click();
		await expect(page.locator("blockquote").filter({ hasText: rows[0].text })).toBeVisible();
		await page.getByRole("combobox", { name: "Review status for REQ-101", exact: true }).selectOption("Approved");
		await expect(page.getByText(/1\/2 approved/)).toBeVisible();
		expect(getProject().current_snapshots.context).toEqual(savedContext);
		expect(getProject().stage_state.context).toEqual(savedContextState);

		await workspace(page, "Inputs").press("Enter");
		await expect(notesInput(page)).toHaveValue(notes);
		const beforeRepeat = getProject();
		await comparePastedSource(page);
		await expect(comparison(page)).toContainText("Unchanged (2)");
		await expect(apply).toHaveCount(0);
		await expect(button(comparison(page), "Save source evidence")).toHaveCount(0);
		const finish = button(comparison(page), "Finish without changes");
		await expect(finish).toHaveAccessibleDescription(/No requirement or source changes\./);
		await finish.press("Enter");
		await expect(comparison(page)).toHaveCount(0);
		await expect(button(page, "Import requirements")).toBeFocused();
		expect(getProject()).toEqual(beforeRepeat);
		const [imports] = await Promise.all([page.waitForResponse(`**${root}/requirement-imports`), page.reload()]);
		expect(await imports.json()).toEqual([]);
		await expect(heading(page, "Context Inputs")).toBeVisible();
		await expect(comparison(page)).toHaveCount(0);
		await expect(button(page, "Review import: pasted-requirements.md")).toHaveCount(0);
		expect(getProject()).toEqual(beforeRepeat);
		await workspace(page, "Review").press("Enter");
		await expect(page.getByText(/1\/2 approved/)).toBeVisible();
		await page.getByRole("button", { name: /^Review REQ-101:/ }).click();
		await page.getByText("Source evidence (1)", { exact: true }).click();
		await expect(page.getByText("Original IDs: CHECKOUT-1", { exact: true })).toBeVisible();
		await expect(page.locator("blockquote").filter({ hasText: rows[0].text })).toBeVisible();
		expect(writes).toEqual([
			"POST /requirements/parse",
			`POST ${root}/requirement-imports/import-1/apply`,
			"POST /requirements/enrich",
			"POST /requirements/enrich",
			`PATCH ${root}`,
			`PATCH ${root}/requirements/reviews`,
			"POST /requirements/parse",
			`DELETE ${root}/requirement-imports/import-2`,
		]);
		expect(errors).toEqual([]);
	});

	test("keeps both sources and the approved identity after cancellation and stale comparison recovery", async ({ page }) => {
		await page.setViewportSize({ width: 1440, height: 900 });
		const { getProject, setProject, writes, errors } = await fixture(page);
		await page.goto("/projects");
		const project = page
			.getByRole("region", { name: "Projects", exact: true })
			.getByRole("listitem")
			.filter({ hasText: getProject().name });
		await project.getByRole("link", { name: "Open", exact: true }).press("Enter");
		await workspace(page, "Inputs").press("Enter");
		await expect(page).toHaveURL(`${root}/inputs`);
		await expect(heading(page, "Context Inputs")).toBeVisible();
		expect(writes).toEqual([]);

		await comparePastedSource(page);
		await button(comparison(page), "Apply reviewed changes").click();
		await button(page, "Review scope").press("Enter");
		const firstRequirement = page.getByRole("button", { name: /^Review REQ-101:/ });
		const reviewStatus = page.getByRole("combobox", { name: "Review status for REQ-101", exact: true });
		await firstRequirement.click();
		await reviewStatus.selectOption("Approved");
		await expect(page.getByText(/1\/2 approved in scope/)).toBeVisible();
		const approvedBaseline = getProject();

		await workspace(page, "Inputs").press("Enter");
		await compareUploadedSource(page);
		await expect(comparison(page)).toContainText("Unchanged (1)");
		await button(comparison(page), `Review incoming requirement: ${uploadedRequirement.text}`).click();
		await comparison(page).getByText("Source evidence and suggested matches", { exact: true }).click();
		await expect(comparison(page).getByText(`Original IDs: ${uploadOriginalId}`, { exact: true })).toBeVisible();
		await expect(comparison(page).locator("blockquote")).toHaveText(uploadedRequirement.text);
		expect(getProject()).toEqual(approvedBaseline);
		await button(comparison(page), "Cancel import").click();
		await expect(comparison(page)).toHaveCount(0);
		await page.reload();
		await expect(heading(page, "Context Inputs")).toBeVisible();
		await expect(button(page, `Review import: ${uploadName}`)).toHaveCount(0);
		expect(getProject()).toEqual(approvedBaseline);
		expect(writes.slice(-2)).toEqual(["POST /requirements/parse", `DELETE ${root}/requirement-imports/import-2`]);

		await compareUploadedSource(page);
		const revisedProject = { ...approvedBaseline, current_revision: approvedBaseline.current_revision + 1 };
		setProject(revisedProject);
		await page.reload();
		await button(page, `Review import: ${uploadName}`).press("Enter");
		await expect(comparison(page).getByRole("alert")).toHaveText("Project changed after this comparison. Compare again before applying.");
		const apply = button(comparison(page), "Apply reviewed changes");
		await expect(apply).toBeDisabled();
		expect(getProject()).toEqual(revisedProject);
		expect(writes.at(-1)).toBe("POST /requirements/parse");
		await button(comparison(page), "Compare again").click();
		await expect(comparison(page).getByText(`${uploadName} · Revision ${revisedProject.current_revision}`, { exact: true })).toBeVisible();
		await expect(apply).toHaveCount(0);
		await expect(button(comparison(page), "Finish without changes")).toHaveCount(0);
		const saveEvidence = button(comparison(page), "Save source evidence");
		await expect(saveEvidence).toHaveAccessibleDescription(/No requirement changes.*source evidence/i);
		await expect(saveEvidence).toBeEnabled();
		await saveEvidence.press("Enter");
		await expect(comparison(page)).toHaveCount(0);
		await button(page, "Review scope").press("Enter");
		await page.reload();
		await expect(page).toHaveURL(`${root}/review`);
		await expect(page.getByText(/1\/2 approved in scope/)).toBeVisible();
		await firstRequirement.click();
		await expect(reviewStatus).toHaveValue("Approved");
		const evidence = page.getByText("Source evidence (2)", { exact: true });
		await evidence.click();
		const citations = page.locator("details").filter({ has: evidence });
		await expect(citations.getByText("pasted-requirements.md", { exact: true })).toBeVisible();
		await expect(citations.getByText("Original IDs: CHECKOUT-1", { exact: true })).toBeVisible();
		await expect(citations.getByText(uploadName, { exact: true })).toBeVisible();
		await expect(citations.getByText(`Original IDs: ${uploadOriginalId}`, { exact: true })).toBeVisible();
		await expect(citations.locator("blockquote")).toHaveText([rows[0].text, rows[0].text]);
		const saved = getProject().current_snapshots.requirements.payload.requirements;
		expect(saved).toHaveLength(2);
		expect(saved[0]).toMatchObject({
			id: rows[0].id,
			requirement_uid: rows[0].requirement_uid,
			content_version: 1,
			review_status: "Approved",
		});
		expect(saved[0].sources).toEqual([
			{ ...rows[0].sources[0], import_id: "import-1" },
			{ ...uploadedRequirement.sources[0], import_id: "import-4" },
		]);
		expect(getProject().current_revision).toBe(revisedProject.current_revision + 1);
		expect(writes).toEqual([
			"POST /requirements/parse",
			`POST ${root}/requirement-imports/import-1/apply`,
			`PATCH ${root}/requirements/reviews`,
			"POST /requirements/parse",
			`DELETE ${root}/requirement-imports/import-2`,
			"POST /requirements/parse",
			`POST ${root}/requirement-imports/import-3/compare`,
			`POST ${root}/requirement-imports/import-4/apply`,
		]);
		expect(errors).toEqual([]);
	});

	test("a source-linked clarification removes only its affected requirement from eligible scope", async ({ page }, testInfo) => {
		await page.setViewportSize({ width: 1440, height: 900 });
		const { writes, errors } = await fixture(page, { existing: true });
		await page.goto(`${root}/review`);
		await expect(heading(page, "Requirement Review Workbench")).toBeVisible();
		expect(writes).toEqual([]);
		const queue = await addSupervisorQuestion(page);
		await queue.getByText("Source and decision history", { exact: true }).click();
		await expect(queue.locator("blockquote").filter({ hasText: rows[1].text })).toBeVisible();
		await expect(
			page.getByRole("status").filter({ hasText: /^1\/2 approved in scope · 1 open question · 0 deferred · 0 excluded · 0 rejected$/ })
		).toHaveCount(1);
		await expect(button(page, "Open scenario plan")).toBeDisabled();
		await page.getByRole("button", { name: /^Review REQ-202:/ }).click();
		await expect(
			page.getByRole("combobox", { name: "Review status for REQ-202", exact: true }).getByRole("option", { name: "Approved", exact: true })
		).toBeDisabled();
		const panel = page.getByRole("region", { name: "Shared project corrections", exact: true });
		for (const [action, status] of [
			["Defer", "deferred"],
			["Exclude", "excluded"],
		]) {
			await button(queue, "Answer REQ-202").click();
			await panel.getByText("Defer or exclude this scope", { exact: true }).click();
			await panel.getByLabel("Reason for the scope decision").fill(reason);
			await button(panel, `${action} affected scope`).click();
			await expect(queue).toContainText(`REQ-202 · ${status}`);
			const disposition = status === "deferred" ? "1 deferred · 0 excluded · 0 rejected" : "0 deferred · 1 excluded · 1 rejected";
			await expect(page.getByRole("status").filter({ hasText: `1/1 approved in scope · 0 open questions · ${disposition}` })).toHaveCount(
				1
			);
			await expect(button(page, "Open scenario plan")).toBeEnabled();
		}
		await page.reload();
		await expect(queue).toContainText("REQ-202 · excluded");
		await expect(
			page.getByRole("status").filter({ hasText: "1/1 approved in scope · 0 open questions · 0 deferred · 1 excluded · 1 rejected" })
		).toHaveCount(1);
		await expect(page.getByText(/Loading project recommendations/)).toHaveCount(0);
		await queue.getByText("Source and decision history", { exact: true }).click();
		await expect(queue.getByText(reason, { exact: true })).toBeVisible();
		await expectNoDocumentOverflow(page, "Review scope and clarification");
		await page.screenshot({ path: testInfo.outputPath("review-scope-clarification.png"), fullPage: true });
		expect(writes).toEqual([
			`POST ${root}/quality-findings`,
			`POST ${root}/quality-findings/threshold-question`,
			`POST ${root}/quality-findings/threshold-question`,
		]);
		expect(errors).toEqual([]);
	});

	test("clarification drafts follow each finding and stay out of other projects with the same IDs", async ({ page }) => {
		const { getProject, writes, errors } = await fixture(page, { existing: true });
		const other = { ...getProject(), project_id: "other-checkout", name: "Other checkout" };
		const findings = rows.map((row) => ({
			id: `question-${row.id}`,
			category: "ambiguous_requirement",
			status: "open",
			summary: `Clarify the policy for ${row.id}`,
			source_snapshot_id: other.current_snapshots.requirements.snapshot_id,
			requirement_ids: [row.id],
		}));
		await page.route("**/projects", (route) => route.fulfill({ json: { projects: [getProject(), other] } }));
		await page.route(`**/projects/${other.project_id}`, (route) => route.fulfill({ json: other }));
		await page.route("**/projects/*/quality-findings", (route) =>
			route.fulfill({ json: { project_revision: other.current_revision, findings } })
		);
		await page.goto(`${root}/review`);
		const panel = page.getByRole("region", { name: "Shared project corrections", exact: true });
		const picker = panel.getByLabel("Finding to resolve");
		const decision = panel.getByLabel("Accepted business decision");
		const correction = panel.getByLabel("Corrected source · REQ-202");
		const reasonField = panel.getByLabel("Reason for the scope decision");
		const rule = "Require approval starting at USD 600.";
		await button(panel, "Defer REQ-202").click();
		await decision.fill(rule);
		await correction.fill(answer);
		await reasonField.fill(reason);
		await picker.selectOption("");
		await expect(decision).toHaveCount(0);
		await button(panel, "Defer REQ-101").click();
		await expect(decision).toHaveValue("");
		await expect(reasonField).toHaveValue("");
		await decision.fill("Allow expired cards only after revalidation.");
		await panel.getByLabel("Corrected source · REQ-101").fill("Revalidate saved cards before checkout.");
		await reasonField.fill("Waiting for the payment team.");
		await picker.selectOption("question-REQ-202");
		await expect(decision).toHaveValue(rule);
		await expect(correction).toHaveValue(answer);
		await expect(reasonField).toHaveValue(reason);
		await panel.getByText("Ask about a missing business rule", { exact: true }).click();
		const questionField = panel.getByLabel("What needs clarification?");
		await questionField.fill(question);

		await button(page, "Show app menu").click();
		await openQaProjectByName(page, other.name);
		await expect(workspace(page, "Review")).toHaveAttribute("href", `/projects/${other.project_id}/review`);
		await workspace(page, "Review").click();
		await expect(picker).toHaveValue("");
		await button(panel, "Defer REQ-202").click();
		await expect(decision).toHaveValue("");
		await expect(correction).toHaveValue(rows[1].text);
		await expect(reasonField).toHaveValue("");
		await expect(questionField).toHaveValue("");
		expect([...writes, ...errors]).toEqual([]);
	});

	for (const [width, height] of [
		[1280, 720],
		[320, 568],
	]) {
		test(`a separate clarification draft survives visible deferral failure and retry at ${width}x${height}`, async ({ page }, testInfo) => {
			await page.setViewportSize({ width, height });
			const { getProject, writes, errors } = await fixture(page, { existing: true, failFirstDeferral: true });
			await page.goto(`${root}/review`);
			const queue = await addSupervisorQuestion(page);
			const panel = page.getByRole("region", { name: "Shared project corrections", exact: true });
			const questionField = queue.getByLabel("What needs clarification?");
			const requirement = queue.getByLabel("Requirement needing clarification");
			await expect(questionField).toHaveValue("");
			await expect(requirement).toHaveValue("");
			const currencyQuestion = "Which currency should be used for express checkout?";
			await requirement.selectOption(rows[0].id);
			await questionField.fill(currencyQuestion);
			await button(queue, "Defer REQ-202").click();
			await expect(questionField).toBeVisible();
			const disclosure = panel.locator("details").filter({ has: page.getByLabel("Reason for the scope decision") });
			const reasonField = disclosure.getByLabel("Reason for the scope decision");
			const defer = button(disclosure, "Defer affected scope");
			const alert = disclosure.getByRole("alert");
			const scope = page.getByRole("status").filter({ hasText: /approved in scope/ });
			await reasonField.fill(reason);
			const payload = { action: "defer", base_project_revision: getProject().current_revision, reason };
			const path = `${root}/quality-findings/threshold-question`;
			for (const attempt of [1, 2]) {
				const request = page.waitForRequest(`**${path}`);
				await defer.click();
				expect((await request).postDataJSON()).toEqual(payload);
				if (attempt === 1) {
					await expect(alert).toContainText("Could not save this deferral.");
					await expect(alert).toBeFocused();
					await expect(defer).toBeEnabled();
					await page.screenshot({ path: testInfo.outputPath(`deferral-error-${width}.png`) });
					await expect(alert).toBeInViewport({ ratio: 1 });
					await expect(defer).toBeInViewport({ ratio: 1 });
					await expect(reasonField).toHaveValue(reason);
					await expect(queue).toContainText("REQ-202 · open");
					await expect(scope).toHaveText("1/2 approved in scope · 1 open question · 0 deferred · 0 excluded · 0 rejected");
				} else {
					await expect(queue).toContainText("REQ-202 · deferred");
					await expect(panel.getByLabel("Finding to resolve")).toHaveValue("");
					await expect(panel.getByRole("alert")).toHaveCount(0);
					await expect(scope).toHaveText("1/1 approved in scope · 0 open questions · 1 deferred · 0 excluded · 0 rejected");
				}
				await expect(questionField).toHaveValue(currencyQuestion);
				await expect(requirement).toHaveValue(rows[0].id);
			}
			await button(queue, "Answer REQ-202").click();
			await expect(reasonField).toHaveValue("");
			await expect(alert).toHaveCount(0);
			expect(writes).toEqual([`POST ${root}/quality-findings`, `POST ${path}`, `POST ${path}`]);
			expect(errors).toEqual([]);
		});
	}

	test("retries a direct deferral and restores generation scope after answering and reviewing the requirement", async ({
		page,
	}, testInfo) => {
		const { getProject, writes, errors } = await fixture(page, { existing: true, failFirstDeferral: true });
		await page.goto(`${root}/review`);
		const queue = await addSupervisorQuestion(page);
		const item = queue.getByRole("listitem").filter({ hasText: question });
		const panel = page.getByRole("region", { name: "Shared project corrections", exact: true });
		const scope = page.getByRole("status").filter({ hasText: /approved in scope/ });
		const scenarios = button(page, "Open scenario plan");
		const review = page.getByRole("button", { name: /^Review REQ-202:/ });
		const row = page.getByRole("row").filter({ has: review });
		const deferred = row.getByText("Deferred · out of scope", { exact: true });
		await expect(button(item, "Answer REQ-202")).toBeVisible();
		await expect(row.getByText("Open question", { exact: true })).toBeVisible();
		await button(item, "Defer REQ-202").press("Enter");
		const reasonField = panel.getByLabel("Reason for the scope decision");
		const defer = button(panel, "Defer affected scope");
		await expect(reasonField).toBeFocused();
		await expect(panel.getByText(/Deferring REQ-202 leaves it out of generation/)).toBeVisible();
		await expect(defer).toBeDisabled();
		await reasonField.fill("   ");
		await expect(defer).toBeDisabled();
		expect(writes).toEqual([`POST ${root}/quality-findings`]);

		await reasonField.fill(reason);
		await defer.press("Enter");
		await expect(panel.getByRole("alert")).toContainText("Could not save this deferral.");
		await expect(reasonField).toHaveValue(reason);
		await expect(deferred).toHaveCount(0);
		await expect(scope).toHaveText("1/2 approved in scope · 1 open question · 0 deferred · 0 excluded · 0 rejected");
		await expect(scenarios).toBeDisabled();
		await defer.press("Enter");
		await expect(item).toContainText("REQ-202 · deferred");
		await expect(deferred).toBeVisible();
		await expect(scenarios).toBeEnabled();
		await page.reload();
		await expect(row.getByText("Needs Review", { exact: true })).toBeVisible();
		await expect(deferred).toBeVisible();
		await expect(scope).toHaveText("1/1 approved in scope · 0 open questions · 1 deferred · 0 excluded · 0 rejected");
		await expect(scenarios).toBeEnabled();
		await expect(item.getByText(reason, { exact: true })).toBeVisible();
		await expect(item).toContainText("Choose Answer to resolve this question");
		await expect(button(item, "Defer REQ-202")).toHaveCount(0);
		await page.screenshot({ path: testInfo.outputPath("deferred-question-after-reload.png"), fullPage: true });

		await button(item, "Answer REQ-202").press("Enter");
		const decision = panel.getByLabel("Accepted business decision");
		await expect(decision).toBeFocused();
		await decision.fill(answer);
		await panel.getByLabel("Corrected source · REQ-202").fill(answer);
		await button(panel, "Accept correction and refresh drafts").press("Enter");
		await expect(item).toContainText("REQ-202 · accepted");
		await expect(button(item, "Answer REQ-202")).toHaveCount(0);
		await expect(scope).toHaveText("1/2 approved in scope · 0 open questions · 0 deferred · 0 excluded · 0 rejected");
		await expect(row).toContainText(answer);
		await expect(deferred).toHaveCount(0);
		await expect(scenarios).toBeDisabled();
		await review.press("Enter");
		await page.getByRole("combobox", { name: "Review status for REQ-202", exact: true }).selectOption("Approved");
		await expect(scope).toHaveText("2/2 approved in scope · 0 open questions · 0 deferred · 0 excluded · 0 rejected");
		await expect(scenarios).toBeEnabled();
		expect(getProject().current_snapshots.requirements.payload.requirements).toMatchObject([
			{ id: rows[0].id, text: rows[0].text, review_status: "Approved" },
			{ id: rows[1].id, text: answer, clarification_status: "resolved", review_status: "Approved" },
		]);
		expect(writes).toEqual([
			`POST ${root}/quality-findings`,
			`POST ${root}/quality-findings/threshold-question`,
			`POST ${root}/quality-findings/threshold-question`,
			`POST ${root}/changes/accept`,
			`PATCH ${root}/requirements/reviews`,
		]);
		expect(errors).toEqual([]);
	});

	test("separates scenario navigation, approval and generation and warns only about preserved tests", async ({ page }, testInfo) => {
		const { getProject, setProject, requests, writes, errors } = await fixture(page, { existing: true });
		const planPath = `${root}/use-cases/generate`;
		const planPost = `POST ${planPath}`;
		const approvalPost = `POST ${root}/use-cases/reviews`;
		const plans = [];
		await page.route(new RegExp(`${root}/approval-continuations(?:[?].*)?$`), (route) =>
			route.fulfill({ json: { enabled: false, tests_enabled: false, saved_review_enabled: false, runs: [] } })
		);
		await page.route(`**${planPath}`, (route) => {
			const project = getProject();
			plans.push(route.request().postDataJSON());
			project.current_revision++;
			saveSnapshot(project, "use_cases", useCaseSnapshotFixture().payload);
			Object.assign(project.current_snapshots.use_cases, {
				project_id: project.project_id,
				project_revision: project.current_revision,
				operation: "use_cases.generate",
				source_snapshot_id: project.current_snapshots.requirements.snapshot_id,
			});
			if (project.stage_state.test_cases) project.stage_state.test_cases.stale = true;
			setProject(project);
			return route.fulfill({ json: project });
		});
		await page.route("**/testcases/generate", (route) => {
			const project = getProject();
			const input = route.request().postDataJSON();
			expect(input.base_project_revision).toBe(project.current_revision);
			expect(input.requirements.map((row) => row.id)).toEqual(["REQ-101", "REQ-202"]);
			expect(input.coverage_plan).toEqual(project.current_snapshots.use_cases.payload.coverage_plan);
			const payload = {
				coverage_plan: input.coverage_plan,
				test_cases: [
					{
						id: "TC-CHECKOUT",
						title: "Confirm express checkout",
						linked_requirement_ids: ["REQ-101"],
						scenario_refs: ["REQ-101-SCN-01"],
						steps: [{ step: 1, action: "Pay with a saved card", expected: "The order is confirmed." }],
					},
				],
			};
			project.current_revision++;
			saveSnapshot(project, "test_cases", payload);
			setProject(project);
			return route.fulfill({ json: payload });
		});
		await page.route("**/automation/execution/preview", (route) =>
			route.fulfill({ json: { executable: [], manual: [], unsupported: [], invalid: [], warnings: [] } })
		);

		await page.goto(`${root}/review`);
		const initialRevision = getProject().current_revision;
		const openPlan = button(page, "Open scenario plan");
		const steps = page.getByRole("navigation", { name: "Workflow steps", exact: true });
		const openTests = button(steps, "Open tests");
		const generate = button(page, "Generate scenarios");
		const tests = button(page, "Generate tests from 2 approved requirements");
		const reviewStatus = page.getByRole("status", { name: "Current human review status", exact: true });
		await expect(page.getByRole("status").filter({ hasText: /^2\/2 approved in scope/ })).toBeVisible();
		await openPlan.press("Enter");
		await expect(page).toHaveURL(`${root}/review/scenarios`);
		await expect(page.getByRole("heading", { level: 1, name: "Scenario plan", exact: true })).toBeVisible();
		await expect(heading(page, "No scenarios yet")).toBeVisible();
		await expect(generate).toBeEnabled();
		await expect(button(page, "Next")).toHaveCount(0);
		await expect(openTests).toHaveAccessibleDescription("Opens Tests without generating anything.");
		await page.screenshot({ path: testInfo.outputPath("empty-scenario-plan.png"), fullPage: true });
		await openTests.press("Enter");
		await expect(page).toHaveURL(`${root}/review/tests`);
		await expect(page.getByRole("region", { name: "Test Cases readiness" })).toContainText("0 concrete test cases");
		await page.goBack();
		await button(steps, "Back to scope").press("Enter");
		await expect(page).toHaveURL(`${root}/review`);
		await openPlan.press("Enter");
		await expect(generate).toBeEnabled();
		expect(writes).toEqual([]);

		await generate.press("Enter");
		const outcome = page.getByRole("status").filter({ hasText: "4 scenarios are ready for human review." });
		await expect(outcome).toHaveText("4 scenarios are ready for human review.");
		await expect(reviewStatus).toHaveText("Awaiting human review");
		await expect(page.getByRole("combobox", { name: /^Review status for REQ-/ })).toHaveCount(4);
		expect(plans).toEqual([{ base_project_revision: initialRevision }]);
		const firstPlan = getProject().current_snapshots.use_cases;
		await openTests.press("Enter");
		await expect(page.getByRole("region", { name: "Test Cases readiness" })).toContainText("Awaiting Use Cases review");
		await expect(tests).toHaveCount(0);
		await page.goBack();
		await button(page, "Approve all").press("Enter");
		const confirm = button(page.getByRole("dialog"), "Approve Use Cases");
		await expect(confirm).toBeEnabled();
		expect(writes).toEqual([planPost]);
		await confirm.press("Enter");
		await expect(reviewStatus).toHaveText("Human approved");
		expect(requests.review[0].payload).toMatchObject({
			snapshot_id: firstPlan.snapshot_id,
			base_project_revision: firstPlan.project_revision,
			decision: "approve",
		});
		await openTests.press("Enter");
		await expect(page.getByText("Approved plan · 4 scenarios", { exact: true })).toBeVisible();
		await expect(tests).toBeEnabled();
		expect(writes).toEqual([planPost, approvalPost]);
		await Promise.all([page.waitForResponse("**/automation/execution/preview", { timeout: 10000 }), tests.press("Enter")]);
		const saved = getProject();
		expect(saved.stage_state.test_cases.stale).toBe(false);

		await page.goto(`${root}/use-cases`);
		await expect(reviewStatus).toHaveText("Human approved");
		await button(page, "Regenerate scenarios").press("Enter");
		await expect(outcome).toHaveText("4 scenarios are ready for human review. Existing test cases were preserved and marked stale.");
		await expect(reviewStatus).toHaveText("Awaiting human review");
		expect(getProject().current_snapshots.test_cases).toEqual(saved.current_snapshots.test_cases);
		expect(getProject().stage_state.test_cases.stale).toBe(true);
		expect(plans).toEqual([{ base_project_revision: initialRevision }, { base_project_revision: saved.current_revision }]);
		expect(writes).toEqual([planPost, approvalPost, "POST /testcases/generate", "POST /automation/execution/preview", planPost]);
		expect(errors).toEqual([]);
	});

	test("links blocked scope to the exact stale Context recovery without starting approval", async ({ page }, testInfo) => {
		await page.setViewportSize({ width: 1366, height: 900 });
		const { getProject, setProject, writes, errors, contextInputs } = await fixture(page, {
			existing: true,
			failInitialContextSave: false,
		});
		const project = getProject();
		project.current_revision = 3;
		const staleContextId = saveSnapshot(project, "context", { app_link: target, notes }, { approved: true, stale: true });
		project.current_snapshots.context.source_snapshot_id = "previous-requirements";
		const requirementsSnapshot = structuredClone(project.current_snapshots.requirements);
		const requirementsState = structuredClone(project.stage_state.requirements);
		setProject(project);
		await page.route(`**${root}/approval-continuations`, (route) =>
			route.fulfill({ json: { enabled: true, tests_enabled: false, runs: [] } })
		);
		await page.route(`**${root}/requirement-imports/extraction-status`, (route) =>
			route.fulfill({ json: { enabled: true, blocked: false, attempt: null } })
		);

		await page.goto(`${root}/review`);
		await expect(heading(page, "Review scope")).toBeVisible();
		await expect(heading(page, "Requirement Review Workbench")).toBeVisible();
		const approvedScope = page.getByRole("status").filter({ hasText: /^2\/2 approved in scope/ });
		await expect(approvedScope).toBeVisible();
		const approval = button(page, "Approve scope and prepare scenarios");
		const continuationEnabled = process.env.E2E_APPROVAL_CONTINUATION_ENABLED === "true";
		if (continuationEnabled) await expect(approval).toBeDisabled();
		const notice = page.getByRole("main").getByRole("status").filter({ hasText: "Saved context is stale." });
		const recovery = notice.getByRole("link", { name: "Open Context", exact: true });
		await expect(recovery).toHaveAttribute("href", `${root}/inputs/context`);
		await expect(notice).toContainText("and select Analyze Context before preparing scenarios.");
		for (const width of [1366, 1440]) {
			await page.setViewportSize({ width, height: 900 });
			await expect(notice).toBeInViewport({ ratio: 1 });
			await expectNoDocumentOverflow(page, `Scope Context recovery at ${width}`);
			await page.screenshot({ path: testInfo.outputPath(`stale-context-scope-${width}.png`), fullPage: true });
		}
		expect(writes).toEqual([]);

		await recovery.focus();
		await expect(recovery).toBeFocused();
		await page.keyboard.press("Enter");
		await expect(page).toHaveURL(`${root}/inputs/context`);
		await expect(heading(page, "Context Inputs")).toBeVisible();
		await expect(notesInput(page)).toHaveValue(notes);
		await expect(
			page.getByText("Saved context is stale. Analyze Context against the current requirements.", { exact: true })
		).toBeVisible();
		expect(writes).toEqual([]);
		await button(page, "Analyze Context").press("Enter");
		await expect(heading(page, "Saved context evidence")).toBeVisible();
		await expect(page.getByText("Saved context is stale. Analyze Context against the current requirements.", { exact: true })).toHaveCount(
			0
		);

		await workspace(page, "Review").press("Enter");
		await expect(page).toHaveURL(`${root}/review`);
		await expect(approvedScope).toBeVisible();
		await expect(notice).toHaveCount(0);
		if (continuationEnabled) await expect(approval).toBeEnabled();
		expect(getProject().current_snapshots.requirements).toEqual(requirementsSnapshot);
		expect(getProject().stage_state.requirements).toEqual(requirementsState);
		expect(getProject().stage_state.context).toMatchObject({ stale: false });
		expect(getProject().current_snapshots.context.snapshot_id).not.toBe(staleContextId);
		expect(getProject().current_snapshots.use_cases).toBeUndefined();
		expect(contextInputs).toHaveLength(1);
		expect(writes).toEqual(["POST /requirements/enrich"]);
		expect(errors).toEqual([]);
		for (const width of [1366, 1440]) {
			await page.setViewportSize({ width, height: 900 });
			await expectNoDocumentOverflow(page, `Recovered Scope at ${width}`);
			await page.screenshot({ path: testInfo.outputPath(`recovered-context-scope-${width}.png`), fullPage: true });
		}
	});

	test("clearing the last input allows restoring saved context after reload without writing", async ({ page }) => {
		const { getProject, setProject, writes, errors } = await fixture(page, { existing: true });
		const project = getProject();
		saveSnapshot(project, "context", { notes, grounded_context: { artifact_sources: [] } }, { approved: true });
		setProject(project);
		await page.goto(`${root}/inputs`);
		await expect(notesInput(page)).toHaveValue(notes);
		await notesInput(page).fill("");
		await expect(page.getByText(/Empty context cannot be saved/)).toBeVisible();
		await page.reload();
		await expect(notesInput(page)).toHaveValue("");
		await expect(page.getByText(/Empty context cannot be saved/)).toBeVisible();
		await expect(page.getByText(/Analyze Context to save it/)).toHaveCount(0);
		await expect(heading(page, "Saved context evidence")).toBeVisible();
		await expect(button(page, "Analyze Context")).toHaveCount(0);
		await button(page, "Restore saved context").click();
		await expect(notesInput(page)).toHaveValue(notes);
		await expect(button(page, "Analyze Context")).toBeEnabled();
		await page.reload();
		await expect(notesInput(page)).toHaveValue(notes);
		expect(writes).toEqual([]);
		expect(errors).toEqual([]);
	});
	test("recovers a testing intent conflict in Inputs before explicitly saving against the latest revision", async ({ page }, testInfo) => {
		await page.setViewportSize({ width: 1440, height: 900 });
		const { getProject, setProject, writes, errors } = await fixture(page, { existing: true });
		const original = getProject();
		const latest = {
			...original,
			current_revision: original.current_revision + 2,
			testing_intent: { objective: "Latest server objective.", risk_emphasis: "regression" },
		};
		let conflicted = false;
		const recoveryResponses = [
			{ status: 503, json: { detail: "Project temporarily unavailable." } },
			{ json: { ...latest, current_revision: latest.current_revision - 1 } },
		];
		await page.route(`**${root}`, async (route) => {
			if (route.request().method() === "PATCH" && !conflicted) {
				expect(route.request().postDataJSON().base_project_revision).toBe(original.current_revision);
				conflicted = true;
				setProject(latest);
				return route.fulfill({
					status: 409,
					json: { detail: { message: "Project has changed since this page loaded.", latest_revision: latest.current_revision } },
				});
			}
			if (route.request().method() === "GET" && conflicted && recoveryResponses.length) {
				return route.fulfill(recoveryResponses.shift());
			}
			return route.fallback();
		});
		await page.goto(`${root}/inputs`);
		const intent = page.getByRole("region", { name: "Testing intent", exact: true });
		const objectiveInput = intent.getByRole("textbox", { name: "Testing objective", exact: true });
		const risk = intent.getByRole("combobox", { name: "Risk emphasis", exact: true });
		await objectiveInput.fill(objective);
		await risk.selectOption("edge_cases");
		const otherTab = await page.context().newPage();
		const other = await fixture(otherTab, { existing: true });
		await otherTab.goto(`${root}/inputs`);
		const otherIntent = otherTab.getByRole("region", { name: "Testing intent", exact: true });
		const otherObjective = "A separate tab's unsaved testing objective.";
		await otherIntent.getByRole("textbox", { name: "Testing objective", exact: true }).fill(otherObjective);
		await otherIntent.getByRole("combobox", { name: "Risk emphasis", exact: true }).selectOption("business_critical");
		await notesInput(page).fill(notes);
		const save = button(intent, "Save testing intent");
		await save.press("Enter");
		await expect(intent.getByRole("alert")).toContainText("The project changed.");
		await expect(save).toBeDisabled();
		await expect(objectiveInput).toHaveValue(objective);
		const reload = button(intent, "Reload latest");
		await expect(reload).toBeEnabled({ timeout: 5000 });
		for (let attempt = 0; attempt < 2; attempt++) {
			await reload.press("Enter");
			await expect(reload).toBeEnabled();
			await expect(intent.getByRole("alert")).toContainText("The latest project could not be loaded.");
			await expect(objectiveInput).toHaveValue(objective);
		}
		await reload.press("Enter");
		await expect(page).toHaveURL(`${root}/inputs`);
		await expect(objectiveInput).toHaveValue(latest.testing_intent.objective);
		await expect(risk).toHaveValue(latest.testing_intent.risk_emphasis);
		await expect(notesInput(page)).toHaveValue(notes);
		await expect(intent.getByText("Draft from an earlier revision", { exact: true })).toBeFocused();
		await expect(intent.getByText(objective, { exact: true })).toBeVisible();
		await expect(save).toBeDisabled();
		expect(writes).toEqual([`PATCH ${root}`]);
		await expectNoDocumentOverflow(page, "Testing intent comparison");
		await page.screenshot({ path: testInfo.outputPath("testing-intent-compare-after-conflict.png") });

		await button(intent, "Use earlier draft").press("Enter");
		await expect(objectiveInput).toBeFocused();
		await expect(objectiveInput).toHaveValue(objective);
		await expect(risk).toHaveValue("edge_cases");
		await expect(intent.getByText("Draft from an earlier revision", { exact: true })).toHaveCount(0);
		await expect(intent).toContainText("Unsaved changes on this device.");
		expect(writes).toEqual([`PATCH ${root}`]);
		await save.press("Enter");
		await expect(intent).toContainText("Testing intent saved to the project.");
		expect(getProject().testing_intent).toEqual({ objective, risk_emphasis: "edge_cases" });
		expect(getProject().current_snapshots).toEqual(original.current_snapshots);
		expect(writes).toEqual([`PATCH ${root}`, `PATCH ${root}`]);
		other.setProject(getProject());
		await otherTab.reload();
		await otherIntent.getByText("Draft from an earlier revision", { exact: true }).press("Enter");
		await expect(otherIntent.getByText(otherObjective, { exact: true })).toBeVisible();
		await expect(otherIntent.locator("dd").filter({ hasText: "Business-critical behavior" })).toBeVisible();
		expect(other.writes).toEqual([]);
		expect(other.errors).toEqual([]);
		expect(errors).toEqual([]);
	});

	test("saving context preserves a different draft in another tab and the shared recovery copy", async ({ page, context }) => {
		const other = await context.newPage();
		const first = await fixture(page, { existing: true, failInitialContextSave: false });
		const second = await fixture(other, { existing: true });
		const otherNotes = "Require supervisor approval before checkout.";
		await Promise.all([page.goto(`${root}/inputs`), other.goto(`${root}/inputs`)]);
		await expect(notesInput(other)).toHaveValue("");
		await page.getByRole("textbox", { name: "Application link", exact: true }).fill(target);
		await notesInput(page).fill(notes);
		await notesInput(other).fill(otherNotes);
		await button(page, "Analyze Context").click();
		await expect(heading(page, "Saved context evidence")).toBeVisible();
		second.setProject(first.getProject());
		await expect(notesInput(other)).toHaveValue(otherNotes);
		await Promise.all([page.reload(), other.reload()]);
		await expect(notesInput(page)).toHaveValue(notes);
		await expect(page.getByText("Context draft from an earlier snapshot")).toHaveCount(0);
		const reopened = await context.newPage();
		const third = await fixture(reopened, { existing: true });
		third.setProject(first.getProject());
		await reopened.goto(`${root}/inputs`);
		for (const tab of [other, reopened]) {
			await expect(notesInput(tab)).toHaveValue(notes);
			await tab.getByText("Context draft from an earlier snapshot", { exact: true }).click();
			await expect(tab.getByText(otherNotes, { exact: true })).toBeVisible();
		}
		expect(first.writes).toEqual(["POST /requirements/enrich"]);
		expect([...second.writes, ...third.writes, ...first.errors, ...second.errors, ...third.errors]).toEqual([]);
	});

	test("discarding an earlier context note leaves the newer shared draft recoverable after closing both tabs", async ({
		page,
		context,
	}) => {
		const other = await context.newPage();
		const first = await fixture(page, { existing: true, failInitialContextSave: false });
		const second = await fixture(other, { existing: true });
		const earlier = "Check the old delivery address before submitting.";
		const newest = "Confirm the updated delivery address on the receipt.";
		const path = `${root}/inputs`;
		const notice = (tab) => tab.getByText("Context draft from an earlier snapshot", { exact: true });
		await Promise.all([page.goto(path), other.goto(path)]);
		await page.getByRole("textbox", { name: "Application link", exact: true }).fill(target);
		await notesInput(page).fill(notes);
		await notesInput(other).fill(earlier);
		await button(page, "Analyze Context").click();
		await expect(heading(page, "Saved context evidence")).toBeVisible();
		const saved = first.getProject();
		second.setProject(saved);
		await other.reload();
		await notice(other).click();
		await expect(other.getByText(earlier, { exact: true })).toBeVisible();

		const checkFreshTab = async () => {
			const tab = await context.newPage();
			const api = await fixture(tab, { existing: true });
			api.setProject(saved);
			await tab.goto(path);
			await expect(notesInput(tab)).toHaveValue(newest);
			await expect(notice(tab)).toHaveCount(0);
			expect([...api.writes, ...api.errors]).toEqual([]);
			await tab.close();
		};
		await notesInput(page).fill(newest);
		await checkFreshTab();
		await button(other, "Discard earlier context draft").click();
		await expect(notice(other)).toHaveCount(0);
		await other.reload();
		await expect(notesInput(other)).toHaveValue(notes);
		await expect(notice(other)).toHaveCount(0);
		await expect(notesInput(page)).toHaveValue(newest);
		expect(first.writes).toEqual(["POST /requirements/enrich"]);
		expect([...second.writes, ...first.errors, ...second.errors]).toEqual([]);
		expect(first.getProject()).toEqual(saved);
		await Promise.all([page.close(), other.close()]);
		await checkFreshTab();
	});

	test("saving a recovered shared draft keeps a newer draft out of the resolved tab", async ({ page, context }) => {
		const first = await fixture(page, { existing: true });
		await page.goto(`${root}/inputs`);
		await page.getByRole("textbox", { name: "Application link", exact: true }).fill(target);
		await notesInput(page).fill(notes);
		const other = await context.newPage();
		const second = await fixture(other, { existing: true, failInitialContextSave: false });
		await other.goto(`${root}/inputs`);
		await expect(notesInput(other)).toHaveValue(notes);
		const newer = "Newer checkout instructions.";
		await notesInput(page).fill(newer);
		await button(other, "Analyze Context").click();
		await expect(heading(other, "Saved context evidence")).toBeVisible();
		await other.reload();
		await expect(notesInput(other)).toHaveValue(notes);
		await expect(other.getByText("Context draft from an earlier snapshot")).toHaveCount(0);
		first.setProject(second.getProject());
		await page.reload();
		await page.getByText("Context draft from an earlier snapshot", { exact: true }).click();
		await expect(page.getByText(newer, { exact: true })).toBeVisible();
		expect(second.writes).toEqual(["POST /requirements/enrich"]);
		expect([...first.writes, ...first.errors, ...second.errors]).toEqual([]);
	});

	test("earlier context and testing intent drafts are visible for comparison and isolated by account", async ({ page }) => {
		const { getProject, setProject, writes, errors } = await fixture(page, { existing: true });
		const project = getProject();
		saveSnapshot(project, "context", { notes: "Original server context." }, { approved: true });
		setProject(project);
		await page.goto(`${root}/inputs`);
		await expect(notesInput(page)).toHaveValue("Original server context.");
		await notesInput(page).fill(notes);
		const intent = page.getByRole("region", { name: "Testing intent", exact: true });
		const objectiveInput = intent.getByRole("textbox", { name: "Testing objective", exact: true });
		await objectiveInput.fill(objective);
		await expect(page.getByRole("status").filter({ hasText: "Unsaved context on this device." })).toBeVisible();
		await expect(intent).toContainText("Unsaved changes on this device.");

		project.current_revision++;
		project.testing_intent = { objective: "Latest server objective.", risk_emphasis: "regression" };
		saveSnapshot(project, "context", { notes: "Latest server context." }, { approved: true });
		setProject(project);
		await page.reload();
		await expect(notesInput(page)).toHaveValue("Latest server context.");
		await expect(objectiveInput).toHaveValue("Latest server objective.");
		const earlierContext = page.getByText("Context draft from an earlier snapshot", { exact: true });
		const earlierIntent = intent.getByText("Draft from an earlier revision", { exact: true });
		await earlierContext.click();
		await expect(page.getByText(notes, { exact: true })).toBeVisible();
		await earlierIntent.click();
		await expect(intent.getByText(objective, { exact: true })).toBeVisible();

		const other = { sub: "another-intake-reviewer", name: "Another intake reviewer", email: "intake-reviewer@example.test" };
		await seedAuthenticatedSession(page, other);
		await page.route("**/auth/me", (route) => route.fulfill({ json: other }));
		await page.reload();
		await expect(notesInput(page)).toHaveValue("Latest server context.");
		await expect(objectiveInput).toHaveValue("Latest server objective.");
		await expect(earlierContext).toHaveCount(0);
		await expect(earlierIntent).toHaveCount(0);
		expect(writes).toEqual([]);
		expect(errors).toEqual([]);
	});
});
