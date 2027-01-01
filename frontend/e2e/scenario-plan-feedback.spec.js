import { expect, test } from "@playwright/test";
import { seedAuthenticatedSession } from "./support/auth.js";
import { USE_CASE_PROJECT_ID, installUseCaseReviewApi, useCaseProjectFixture, useCaseSnapshotFixture } from "./support/use-case-review.js";

const scenarioId = "REQ-101-SCN-01";
const secondId = "REQ-101-SCN-02";
const status = (page, id = scenarioId) => page.getByRole("combobox", { name: `Review status for ${id}`, exact: true });
const unsaved = (page, id) =>
	page
		.getByRole("row")
		.filter({ has: status(page, id) })
		.getByText("Unsaved", { exact: true });
const comparison = (page, id) =>
	page.getByRole("region", { name: "Compare unsaved reviews" }).getByRole("group", { name: `Compare ${id}`, exact: true });

async function openReview(page, options) {
	const api = await installUseCaseReviewApi(page, options);
	await seedAuthenticatedSession(page);
	const section = process.env.E2E_PROJECT_WORKSPACES_V2 === "true" ? "review/scenarios" : "use-cases";
	await page.goto(`/projects/${USE_CASE_PROJECT_ID}/${section}`);
	await expect(status(page)).toBeVisible();
	return api;
}

const button = (scope, name) => scope.getByRole("button", { name, exact: true });
const requestChangesIn = (tab) => button(tab.getByRole("region", { name: "Use Cases review actions" }), "Request changes");
const commentIn = (tab) => tab.getByRole("dialog").getByRole("textbox", { name: /Review comment/ });

test("approving a plan preserves another tab’s unsent change request", async ({ page, context }) => {
	const first = await openReview(page);
	const feedback = "Check a foreign currency refund.";
	await button(page, "Approve all").click();
	await commentIn(page).fill("Approved after review.");
	const other = await context.newPage();
	const second = await openReview(other);
	await requestChangesIn(other).click();
	await expect(commentIn(other)).toHaveValue("", { timeout: 3000 });
	await commentIn(other).fill(feedback);
	await button(other.getByRole("dialog"), "Cancel").click();
	await other.reload();
	await requestChangesIn(other).click();
	await expect(commentIn(other)).toHaveValue(feedback);
	await button(page.getByRole("dialog"), "Approve Use Cases").click();
	await expect(page.getByRole("dialog")).toHaveCount(0);
	await button(page, "Review details").click();
	await expect(page.getByRole("dialog").getByRole("radio", { name: /^Approve/ })).toBeFocused();
	await button(page.getByRole("dialog"), "Cancel").click();
	second.setProject(first.getProject());
	await Promise.all([other.reload(), page.reload()]);
	const fresh = await context.newPage();
	const third = await openReview(fresh, { initialProject: first.getProject() });
	for (const tab of [other, fresh, page]) {
		await requestChangesIn(tab).click();
		await expect(commentIn(tab)).toHaveValue(tab === page ? "" : feedback);
		await tab
			.getByRole("dialog")
			.getByRole("radio", { name: /^Approve/ })
			.check();
		await expect(commentIn(tab)).toHaveValue("");
	}
	expect(first.requests.review.map(({ payload }) => payload.comment)).toEqual(["Approved after review."]);
	expect([...second.requests.review, ...third.requests.review]).toEqual([]);
});

test("a saved scenario preserves another tab’s independent row and its revision guard", async ({ page, context }) => {
	const other = await context.newPage();
	const [first, second] = await Promise.all([openReview(page), openReview(other)]);
	await status(page).selectOption("request_changes");
	await status(other, secondId).selectOption("request_changes");
	await expect(unsaved(other, secondId)).toBeVisible();
	await button(page, "Save reviews").click();
	await expect(page.getByRole("status", { name: "Review outcome" })).toHaveText("Scenario reviews saved.");
	second.setProject(first.getProject());
	await Promise.all([other.reload(), page.reload()]);
	await expect(status(page)).toHaveValue("request_changes");
	await expect(button(page, "Save reviews")).toHaveCount(0);
	const fresh = await context.newPage();
	const third = await openReview(fresh, { initialProject: first.getProject() });
	for (const tab of [other, fresh]) {
		await expect(status(tab)).toHaveValue("request_changes");
		await expect(status(tab, secondId)).toHaveValue("request_changes");
		await expect(unsaved(tab, scenarioId)).toHaveCount(0);
		await expect(unsaved(tab, secondId)).toBeVisible();
		await expect(tab.getByText(/Project changed while you were editing/)).toBeVisible();
		await expect(button(tab, "Save reviews")).toBeDisabled();
		await expect(comparison(tab, secondId)).toContainText(/Saved.*Needs review/);
		await expect(comparison(tab, secondId)).toContainText(/Your edit.*Changes requested/);
	}
	expect(first.requests.review).toHaveLength(1);
	expect(first.requests.review[0].payload.scenario_reviews.map((row) => row.scenario_id)).toEqual([scenarioId]);
	await button(comparison(fresh, secondId), `Discard edit for ${secondId}`).click();
	await expect(status(fresh, secondId)).toHaveValue("needs_review");
	await expect(status(fresh)).toHaveValue("request_changes");
	await expect(button(fresh, "Save reviews")).toHaveCount(0);
	await button(comparison(other, secondId), `Reapply edit for ${secondId}`).click();
	await expect(unsaved(other, secondId)).toBeVisible();
	await expect(button(other, "Save reviews")).toBeEnabled();
	expect([...second.requests.review, ...third.requests.review]).toEqual([]);
	await button(other, "Save reviews").click();
	await expect(other.getByRole("status", { name: "Review outcome" })).toHaveText("Scenario reviews saved.");
	expect(second.requests.review).toHaveLength(1);
	expect(second.requests.review[0].payload).toEqual({
		snapshot_id: first.getProject().current_snapshots.use_cases.snapshot_id,
		base_project_revision: first.getProject().current_revision,
		decision: "review_scenarios",
		comment: null,
		scenario_reviews: [{ requirement_id: "REQ-101", scenario_id: secondId, status: "request_changes", quality_flags: [] }],
	});
	await other.reload();
	for (const id of [scenarioId, secondId]) {
		await expect(status(other, id)).toHaveValue("request_changes");
		await expect(unsaved(other, id)).toHaveCount(0);
	}
	await expect(button(other, "Save reviews")).toHaveCount(0);
});

test("conflicting edits require an explicit choice for each row before saving", async ({ page, context }) => {
	const other = await context.newPage();
	const [first, second] = await Promise.all([openReview(page), openReview(other)]);
	for (const id of [scenarioId, secondId]) {
		await status(page, id).selectOption("approved");
		await status(other, id).selectOption("request_changes");
	}
	await button(page, "Save reviews").click();
	await expect(page.getByRole("status", { name: "Review outcome" })).toHaveText("Scenario reviews saved.");
	second.setProject(first.getProject());
	await other.reload();
	const save = button(other, "Save reviews");
	await expect(save).toBeDisabled();
	const counts = other.getByRole("status").filter({ hasText: "of 4 approved" });
	await expect(counts).toHaveText("2 unsaved reviews · 2 of 4 approved at last save · Showing 4 scenarios");
	for (const id of [scenarioId, secondId]) {
		const group = comparison(other, id);
		await expect(group).toContainText(/Saved.*Approved/);
		await expect(group).toContainText(/Your edit.*Changes requested/);
		await expect(button(group, `Reapply edit for ${id}`)).toHaveCount(0);
		await expect(unsaved(other, id)).toBeVisible();
	}
	const search = other.getByRole("searchbox", { name: "Search use cases" });
	await search.fill("REQ-202");
	await expect(status(other)).toHaveCount(0);
	await expect(counts).toHaveText("2 unsaved reviews · 2 of 4 approved at last save · Showing 2 scenarios");
	await button(comparison(other, secondId), `Discard edit for ${secondId}`).click();
	await expect(counts).toHaveText("1 unsaved review · 2 of 4 approved at last save · Showing 2 scenarios");
	await search.clear();
	await expect(unsaved(other, secondId)).toHaveCount(0);
	await expect(status(other, secondId)).toHaveValue("approved");
	await expect(status(other)).toHaveValue("request_changes");
	await expect(counts).toHaveText("1 unsaved review · 2 of 4 approved at last save · Showing 4 scenarios");
	await expect(save).toBeDisabled();
	await button(comparison(other, scenarioId), `Keep my edit for ${scenarioId}`).click();
	await expect(unsaved(other, scenarioId)).toBeVisible();
	await expect(counts).toHaveText("1 unsaved review · 2 of 4 approved at last save · Showing 4 scenarios");
	await expect(save).toBeEnabled();
	expect(second.requests.review).toHaveLength(0);
	await save.click();
	await expect(other.getByRole("status", { name: "Review outcome" })).toHaveText("Scenario reviews saved.");
	await expect(counts).toHaveText("1 of 4 approved · Showing 4 scenarios");
	expect(second.requests.review).toHaveLength(1);
	expect(second.requests.review[0].payload).toMatchObject({
		base_project_revision: first.getProject().current_revision,
		decision: "review_scenarios",
		scenario_reviews: [{ scenario_id: scenarioId, status: "request_changes" }],
	});
	await other.reload();
	await expect(status(other)).toHaveValue("request_changes");
	await expect(status(other, secondId)).toHaveValue("approved");
	await expect(button(other, "Save reviews")).toHaveCount(0);
});

test("a fresh tab preserves the other edit on partial discard and cannot reapply stale approvals", async ({ page, context }) => {
	const original = await openReview(page);
	await status(page).selectOption("approved");
	await status(page, secondId).selectOption("request_changes");
	const current = original.getProject();
	current.current_revision++;
	current.stage_state.use_cases.stale = true;
	const fresh = await context.newPage();
	const latest = await openReview(fresh, { initialProject: current });
	await expect(comparison(fresh, scenarioId)).toContainText("This plan is stale");
	await expect(button(fresh, `Reapply edit for ${scenarioId}`)).toHaveCount(0);
	await button(fresh, `Discard edit for ${scenarioId}`).click();
	await expect(comparison(fresh, scenarioId)).toHaveCount(0);
	await fresh.reload();
	await expect(comparison(fresh, secondId)).toContainText("Changes requested");
	await button(fresh, `Reapply edit for ${secondId}`).click();
	await expect(button(fresh, "Save reviews")).toBeEnabled();
	await expect(status(fresh)).toHaveValue("needs_review");
	expect([...original.requests.review, ...latest.requests.review]).toEqual([]);
});

test("a rejected edit stays unsaved and is reference-only on a new plan version", async ({ page }) => {
	const api = await openReview(page, { reviewScenarios: [{ status: 503 }] });
	await status(page).selectOption("approved");
	await button(page, "Save reviews").click();
	await expect(button(page, "Retry saving reviews")).toBeVisible();
	await expect(unsaved(page, scenarioId)).toBeVisible();
	await expect(status(page)).toHaveValue("approved");
	const revision = api.getProject().current_revision + 1;
	const snapshot = useCaseSnapshotFixture({ snapshot_id: "snapshot-use-cases-v4", version: 4, project_revision: revision });
	api.setProject(useCaseProjectFixture({ snapshot, current_revision: revision }));
	await page.reload();
	await expect(page.getByText("Previous source draft kept for reference", { exact: true })).toBeVisible();
	await expect(status(page)).toHaveValue("needs_review");
	await expect(unsaved(page, scenarioId)).toHaveCount(0);
	await expect(page.getByRole("region", { name: "Compare unsaved reviews" })).toHaveCount(0);
	await expect(button(page, "Save reviews")).toHaveCount(0);
	expect(api.requests.review).toHaveLength(1);
});

test("saving a scenario preserves unsent whole-plan feedback across reload", async ({ page }) => {
	const api = await openReview(page);
	const feedback = "Cover conversion for a foreign card.";
	const requestChanges = requestChangesIn(page);
	const dialog = page.getByRole("dialog");
	const comment = commentIn(page);
	await requestChanges.click();
	await comment.fill(feedback);
	await dialog.getByRole("button", { name: "Cancel" }).click();
	await status(page).selectOption("approved");
	await expect(requestChanges).toBeDisabled();
	await page.getByRole("button", { name: "Save reviews", exact: true }).click();
	await expect(page.getByRole("status", { name: "Review outcome" })).toHaveText("Scenario reviews saved.");
	expect(api.requests.review[0].payload).toMatchObject({
		decision: "review_scenarios",
		comment: null,
		scenario_reviews: [{ scenario_id: scenarioId, status: "approved" }],
	});
	await page.reload();
	await expect(status(page)).toHaveValue("approved");
	await requestChanges.click();
	await expect(comment).toHaveValue(feedback);
	expect(api.requests.review).toHaveLength(1);
	await dialog.getByRole("button", { name: "Request changes", exact: true }).click();
	await expect(dialog).toHaveCount(0);
	expect(api.requests.review[1].payload).toMatchObject({
		decision: "request_changes",
		comment: feedback,
		base_project_revision: api.requests.review[0].payload.base_project_revision + 1,
	});
});
