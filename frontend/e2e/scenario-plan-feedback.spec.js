import { expect, test } from "@playwright/test";
import { seedAuthenticatedSession } from "./support/auth.js";
import { USE_CASE_PROJECT_ID, installUseCaseReviewApi } from "./support/use-case-review.js";

const scenarioId = "REQ-101-SCN-01";
const status = (page) => page.getByRole("combobox", { name: `Review status for ${scenarioId}`, exact: true });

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
	const secondRow = (tab) => tab.getByRole("combobox", { name: "Review status for REQ-101-SCN-02", exact: true });
	await status(page).selectOption("request_changes");
	await secondRow(other).selectOption("request_changes");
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
		await expect(secondRow(tab)).toHaveValue("request_changes");
		await expect(tab.getByText(/Project changed while you were editing/)).toBeVisible();
		await expect(button(tab, "Save reviews")).toBeDisabled();
	}
	expect(first.requests.review).toHaveLength(1);
	expect(first.requests.review[0].payload.scenario_reviews.map((row) => row.scenario_id)).toEqual([scenarioId]);
	expect([...second.requests.review, ...third.requests.review]).toEqual([]);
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
