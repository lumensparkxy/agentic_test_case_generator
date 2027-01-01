import { expect, test } from "@playwright/test";
import { seedAuthenticatedSession } from "./support/auth.js";
import {
	USE_CASE_BASE_REVISION,
	USE_CASE_PROJECT_ID,
	USE_CASE_SNAPSHOT_ID,
	installUseCaseReviewApi,
	useCaseProjectFixture,
} from "./support/use-case-review.js";
import { TEST_USER_ID } from "./support/workspace.js";

const section = process.env.E2E_PROJECT_WORKSPACES_V2 === "true" ? "review/scenarios" : "use-cases";
const button = (scope, name) => scope.getByRole("button", { name, exact: true });

for (const [width, height] of [
	[568, 320],
	[320, 568],
	[1440, 900],
]) {
	test(`filtered approval keeps scope and coverage in view at ${width}x${height}`, async ({ page }, testInfo) => {
		await page.setViewportSize({ width, height });
		const api = await installUseCaseReviewApi(page);
		await seedAuthenticatedSession(page);
		await page.goto(`/projects/${USE_CASE_PROJECT_ID}/${section}`);
		const search = page.getByRole("searchbox", { name: "Search use cases" });
		await search.fill("REQ-101");
		await expect(page.getByRole("button", { name: /^Review REQ-101-SCN-/ })).toHaveCount(2);
		await expect(page.getByRole("button", { name: /^Review REQ-202-SCN-/ })).toHaveCount(0);

		const open = button(page.getByRole("region", { name: "Use Cases review actions" }), "Approve all");
		const dialog = page.getByRole("dialog");
		const comment = dialog.getByRole("textbox", { name: /^Review comment/ });
		const approve = button(dialog, "Approve Use Cases");
		const coverage = dialog.getByRole("region", { name: "Coverage needs review" });
		const reminder = dialog.locator(".approval-reminder");
		const concern = "REQ-202 needs an explicit converted-currency scenario.";
		const compact = width <= 640 || height <= 760;
		const scope = compact ? reminder.locator("strong") : dialog.locator("#use-case-review-scope");
		const risk = compact ? reminder.locator("p") : coverage.getByText(concern, { exact: true });
		const draft = "Check whether the threshold applies before conversion.";
		const checkVisible = async (stage) => {
			if (compact) await page.screenshot({ path: testInfo.outputPath(`approval-${width}-${stage}.png`) });
			await expect(scope).toContainText("all 4 scenarios");
			await expect(risk).toContainText(concern);
			for (const item of [scope, risk]) {
				await expect(item).toBeVisible();
				await expect(item).toBeInViewport({ ratio: 0.99 });
				expect(await item.evaluate((node) => node.scrollHeight - node.clientHeight)).toBeLessThanOrEqual(1);
			}
		};
		for (const state of ["empty", "restored"]) {
			await open.click();
			await expect(comment).toBeFocused();
			await expect(comment).toHaveValue(state === "empty" ? "" : draft);
			if (state === "restored") await expect(comment).toHaveAccessibleDescription(/restored.*approval/i);
			await checkVisible(`${state}-open`);
			await page.keyboard.press("Tab");
			await page.keyboard.press("Tab");
			await expect(approve).toBeFocused();
			await expect(approve).toBeInViewport({ ratio: 0.99 });
			await checkVisible(`${state}-approve`);
			if (state === "empty") {
				await comment.fill(draft);
			} else {
				for (let step = 0; step < 4; step++) await page.keyboard.press("Shift+Tab");
				const inspect = coverage.getByText("Inspect coverage", { exact: true });
				await expect(inspect).toBeFocused();
				await page.keyboard.press("Enter");
				await expect(coverage.getByText("High-value purchases require approval from a checkout supervisor.")).toBeVisible();
				await expect(comment).toHaveValue(draft);
			}
			await page.keyboard.press("Escape");
			await expect(open).toBeFocused();
			await expect(search).toHaveValue("REQ-101");
		}
		expect(api.requests.review).toHaveLength(0);
	});
}

test("approval exposes a filtered-out coverage gap and keeps the decision intact through keyboard inspection", async ({ page }) => {
	const api = await installUseCaseReviewApi(page);
	await seedAuthenticatedSession(page);
	await page.goto(`/projects/${USE_CASE_PROJECT_ID}/${section}`);
	const search = page.getByRole("searchbox", { name: "Search use cases" });
	const status = page.getByRole("combobox", { name: "Filter by review status" });
	const affectedRow = page.getByRole("row").filter({ hasText: "REQ-202-SCN-01" });
	await expect(affectedRow).toBeVisible();
	await status.selectOption("needs_review");
	await search.fill("REQ-101");
	await expect(affectedRow).toHaveCount(0);

	const bar = page.getByRole("region", { name: "Use Cases review actions" });
	const dialog = page.getByRole("dialog");
	const coverage = dialog.getByRole("region", { name: "Coverage needs review" });
	await button(bar, "Approve all").click();
	await expect(dialog).toContainText("all 4 scenarios");
	await expect(dialog).toContainText("including scenarios hidden by search");
	const finding = coverage.getByText("REQ-202 needs an explicit converted-currency scenario.", { exact: true });
	await expect(finding).toHaveCount(1);
	await expect(finding).toBeVisible();

	const comment = dialog.getByRole("textbox", { name: /^Review comment/ });
	const draft = "I reviewed the currency exception.";
	await comment.fill(draft);
	const inspect = coverage.getByText("Inspect coverage", { exact: true });
	const requirement = coverage.getByText("High-value purchases require approval from a checkout supervisor.");
	await expect(requirement).toBeHidden();
	await page.keyboard.press("Shift+Tab");
	await page.keyboard.press("Shift+Tab");
	await expect(inspect).toBeFocused();
	await page.keyboard.press("Enter");
	await expect(requirement).toBeVisible();
	await expect(coverage).toContainText("Structural plan coverage 100%");
	await expect(coverage).toContainText(/72.*threshold 85/);
	await expect(coverage).toContainText(/business behavior/i);
	await page.keyboard.press("Space");
	await expect(requirement).toBeHidden();
	await expect(inspect).toBeFocused();
	await expect(comment).toHaveValue(draft);
	await expect(button(dialog, "Approve Use Cases")).toBeEnabled();
	await page.keyboard.press("Escape");
	await expect(button(bar, "Approve all")).toBeFocused();
	await expect(search).toHaveValue("REQ-101");
	await expect(status).toHaveValue("needs_review");
	await expect(affectedRow).toHaveCount(0);
	await button(bar, "Request changes").click();
	await expect(button(dialog, "Request changes")).toBeVisible();
	await expect(coverage).toHaveCount(0);
	expect(api.requests.review).toHaveLength(0);
});

test("a clean plan offers approval without a coverage warning", async ({ page }) => {
	const initialProject = useCaseProjectFixture();
	initialProject.current_snapshots.use_cases.payload.review = {
		approved: true,
		score: 100,
		threshold: 85,
		blocking_issues: [],
		unmet_criteria: [],
	};
	const api = await installUseCaseReviewApi(page, { initialProject });
	await seedAuthenticatedSession(page);
	await page.goto(`/projects/${USE_CASE_PROJECT_ID}/${section}`);
	await button(page, "Approve all").click();
	const dialog = page.getByRole("dialog");
	await expect(button(dialog, "Approve Use Cases")).toBeEnabled();
	await expect(dialog.getByRole("region", { name: "Coverage needs review" })).toHaveCount(0);
	expect(api.requests.review).toHaveLength(0);
});

test("a single-comment draft from before the upgrade resumes only its recorded decision", async ({ page }) => {
	const api = await installUseCaseReviewApi(page);
	await seedAuthenticatedSession(page);
	const feedback = "Approved after checking both currencies.";
	await page.addInitScript(({ key, record }) => localStorage.setItem(key, JSON.stringify(record)), {
		key: `tcg.draft.v1:${JSON.stringify([TEST_USER_ID, USE_CASE_PROJECT_ID, "use-case-decision"])}`,
		record: { snapshotId: USE_CASE_SNAPSHOT_ID, value: { decision: "approve", revision: USE_CASE_BASE_REVISION, comment: feedback } },
	});
	await page.goto(`/projects/${USE_CASE_PROJECT_ID}/${section}`);
	const dialog = page.getByRole("dialog");
	const comment = dialog.getByRole("textbox", { name: /^Review comment/ });
	await button(page.getByRole("region", { name: "Use Cases review actions" }), "Request changes").click();
	await expect(comment).toHaveValue("");
	await dialog.getByRole("radio", { name: /^Approve/ }).check();
	await expect(comment).toHaveValue(feedback);
	await expect(comment).toHaveAccessibleDescription(/restored.*approval/i);
	expect(api.requests.review).toHaveLength(0);
});

test("changing to approval keeps unsent change feedback separate across reload", async ({ page }) => {
	const api = await installUseCaseReviewApi(page);
	await seedAuthenticatedSession(page);
	await page.goto(`/projects/${USE_CASE_PROJECT_ID}/${section}`);
	const bar = page.getByRole("region", { name: "Use Cases review actions" });
	const dialog = page.getByRole("dialog");
	const comment = dialog.getByRole("textbox", { name: /^Review comment/ });
	const feedback = "Show the receipt amount in both currencies.";
	await button(bar, "Request changes").click();
	await comment.fill(feedback);
	await dialog.getByRole("radio", { name: /^Approve/ }).check();
	await expect(comment).toHaveValue("", { timeout: 3000 });
	await comment.fill("The totals are correct.");
	await page.reload();
	await button(bar, "Request changes").click();
	await expect(comment).toHaveValue(feedback);
	await expect(comment).toHaveAccessibleDescription(/restored.*change request/i);
	await dialog.getByRole("radio", { name: /^Approve/ }).check();
	await expect(comment).toHaveValue("The totals are correct.");
	await comment.clear();
	await button(dialog, "Approve Use Cases").click();
	await expect(dialog).toHaveCount(0);
	expect(api.requests.review.map(({ payload }) => [payload.decision, payload.comment])).toEqual([["approve", null]]);
	await page.reload();
	await button(bar, "Request changes").click();
	await expect(comment).toHaveValue(feedback);
});

test("a new decision never reuses committed feedback and a failed request keeps fresh feedback", async ({ page }) => {
	const api = await installUseCaseReviewApi(page, { reviewScenarios: [{}, { status: 503 }, {}] });
	await seedAuthenticatedSession(page);
	await page.goto(`/projects/${USE_CASE_PROJECT_ID}/${section}`);
	const bar = page.getByRole("region", { name: "Use Cases review actions" });
	const dialog = page.getByRole("dialog");
	const comment = dialog.getByRole("textbox", { name: /Review comment/ });
	const original = "The checkout coverage looks correct.";
	const changes = "Also cover anonymous checkout.";
	await button(bar, "Approve all").click();
	await comment.fill(original);
	await button(dialog, "Approve Use Cases").click();
	await expect(dialog).toHaveCount(0);
	await expect(page.getByRole("region", { name: "Human review status", includeHidden: true })).toContainText(original);
	await button(bar, "Review details").click();
	await expect(dialog.getByRole("blockquote")).toHaveText(original);
	await expect(comment).toHaveValue("", { timeout: 3000 });
	await button(dialog, "Cancel").click();
	await button(bar, "Request changes").click();
	await expect(comment).toHaveValue("");
	await button(dialog, "Request changes").click();
	await expect(dialog.getByRole("alert")).toContainText("Comment required");
	expect(api.requests.review).toHaveLength(1);
	await comment.fill(changes);
	await button(dialog, "Request changes").click();
	await expect(dialog.getByRole("alert")).toContainText("Decision not saved");
	await expect(comment).toHaveValue(changes);
	await button(dialog, "Retry").click();
	await expect(dialog).toHaveCount(0);
	expect(api.requests.review.map(({ payload }) => [payload.decision, payload.comment])).toEqual([
		["approve", original],
		["request_changes", changes],
		["request_changes", changes],
	]);
});
