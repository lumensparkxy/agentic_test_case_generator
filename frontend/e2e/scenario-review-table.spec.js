import { expect, test } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { seedAuthenticatedSession } from "./support/auth.js";
import {
	applyUseCaseReviewDecision,
	installUseCaseReviewApi,
	useCaseProjectFixture,
	USE_CASE_PROJECT_ID,
} from "./support/use-case-review.js";
const scenarioId = "REQ-101-SCN-01";
const status = (page) => page.getByRole("combobox", { name: `Review status for ${scenarioId}`, exact: true });
const counts = (page) => page.getByRole("status").filter({ hasText: "of 4 approved" });
async function open(page, options = {}) {
	const api = await installUseCaseReviewApi(page, options);
	await seedAuthenticatedSession(page);
	await page.goto(`/projects/${USE_CASE_PROJECT_ID}/use-cases`);
	await expect(status(page)).toBeVisible();
	return api;
}

test(
	"persists scenario status and multiple quality flags, filters rows and preserves full approval scope",
	{ tag: [] },
	async ({ page }) => {
		const api = await open(page);
		await status(page).selectOption("approved");
		const row = page.getByRole("row").filter({ has: status(page) });
		await row.getByRole("button", { name: `Quality flags for ${scenarioId}`, exact: true }).click();
		await row.getByRole("checkbox", { name: "Ambiguous", exact: true }).check();
		await row.getByRole("checkbox", { name: "Not testable", exact: true }).check();
		await expect(page.getByRole("button", { name: "Approve all", exact: true })).toBeDisabled();
		expect(api.requests.review).toHaveLength(0);
		await page.getByRole("button", { name: "Save reviews", exact: true }).click();
		await expect(page.getByRole("status", { name: "Review outcome" })).toHaveText("Scenario reviews saved.");
		expect(api.requests.review[0].payload.scenario_reviews).toEqual([
			{ requirement_id: "REQ-101", scenario_id: scenarioId, status: "approved", quality_flags: ["Ambiguous", "Not testable"] },
		]);
		await expect(page.getByText("1 of 4 approved", { exact: false })).toBeVisible();
		await page.reload();
		await expect(status(page)).toHaveValue("approved");
		await expect(row.getByRole("button", { name: `Quality flags for ${scenarioId}`, exact: true })).toContainText("(2)");
		await page.getByRole("combobox", { name: "Filter by review status", exact: true }).selectOption("approved");
		await expect(page.locator(".scenario-review-row")).toHaveCount(1);
		await page.getByRole("button", { name: "Quality flag filters", exact: true }).click();
		await page.getByRole("checkbox", { name: "Duplicate", exact: true }).check();
		await expect(page.getByText("No scenarios match these filters.")).toBeVisible();
		await page.getByRole("button", { name: "Approve all", exact: true }).click();
		const dialog = page.getByRole("dialog");
		await expect(dialog).toContainText("all 4 scenarios");
		await dialog.getByRole("button", { name: "Approve Use Cases", exact: true }).click();
		await expect(page.getByRole("status", { name: "Review outcome" })).toHaveText("Use Cases approved.");
		expect(
			Object.values(api.getProject().stage_state.use_cases.metadata.scenario_reviews.items).every((item) => item.status === "approved")
		).toBe(true);
	}
);

test("retains drafts and retries the identical failed save", async ({ page }) => {
	const api = await open(page, { reviewScenarios: [{ status: 503 }, {}] });
	await status(page).selectOption("request_changes");
	await page.getByRole("button", { name: "Save reviews", exact: true }).click();
	await expect(page.getByRole("alert")).toContainText("unavailable");
	await expect(status(page)).toHaveValue("request_changes");
	await expect(counts(page)).toHaveText("1 unsaved review · 0 of 4 approved at last save · Showing 4 scenarios");
	await page.getByRole("button", { name: "Retry saving reviews", exact: true }).click();
	await expect(page.getByRole("status", { name: "Review outcome" })).toHaveText("Scenario reviews saved.");
	await expect(counts(page)).toHaveText("0 of 4 approved · Showing 4 scenarios");
	expect(api.requests.review[1].payload).toEqual(api.requests.review[0].payload);
	expect(api.requests.review[1].headers["x-request-id"]).toBe(api.requests.review[0].headers["x-request-id"]);
});

test("changing back to the saved status removes the local edit", async ({ page }) => {
	const api = await open(page);
	await status(page).selectOption("approved");
	await expect(page.getByText("Unsaved", { exact: true })).toBeVisible();
	await status(page).selectOption("needs_review");
	await expect(page.getByText("Unsaved", { exact: true })).toHaveCount(0);
	await expect(page.getByRole("button", { name: "Save reviews" })).toHaveCount(0);
	expect(api.requests.review).toHaveLength(0);
});

test("conflict reload preserves a hidden draft and compares new flags before saving", async ({ page }) => {
	const api = await open(page, {
		reviewScenarios: [{ status: 409, payload: { detail: { message: "Another reviewer changed the plan.", reload_required: true } } }],
	});
	await status(page).selectOption("approved");
	await page.getByRole("searchbox", { name: "Search use cases" }).fill("REQ-202");
	const save = page.getByRole("button", { name: "Save reviews" });
	await save.click();
	const reload = page.getByRole("button", { name: "Reload and compare" });
	await expect(reload).toBeVisible();
	api.setProject(
		applyUseCaseReviewDecision(api.getProject(), {
			decision: "review_scenarios",
			scenario_reviews: [{ requirement_id: "REQ-101", scenario_id: scenarioId, status: "needs_review", quality_flags: ["Ambiguous"] }],
		})
	);
	await reload.click();
	const comparison = page.getByRole("group", { name: `Compare ${scenarioId}` });
	await expect(comparison).toContainText("Ambiguous");
	await expect(comparison.getByRole("button", { name: /Keep my edit/ })).toBeVisible();
	await expect(save).toBeDisabled();
	await comparison.getByRole("button", { name: /Discard edit/ }).click();
	await page.getByRole("searchbox", { name: "Search use cases" }).clear();
	await expect(counts(page)).toHaveText("0 of 4 approved · Showing 4 scenarios");
	await expect(status(page)).toHaveValue("needs_review");
	await expect(page.getByRole("button", { name: `Quality flags for ${scenarioId}` })).toContainText("(1)");
	expect(api.requests.review).toHaveLength(1);
});

test("conflicts allow reload and discard instead of silently rebasing draft decisions", async ({ page }) => {
	const api = await open(page, {
		reviewScenarios: [{ status: 409, payload: { detail: { message: "Another reviewer changed this version.", reload_required: true } } }],
	});
	await status(page).selectOption("approved");
	await page.getByRole("button", { name: "Save reviews", exact: true }).click();
	await expect(page.getByRole("alert")).toContainText("Another reviewer changed");
	await expect(page.getByRole("button", { name: "Save reviews", exact: true })).toBeDisabled();
	await page.getByRole("button", { name: "Reload latest and discard edits", exact: true }).click();
	await expect(status(page)).toHaveValue("needs_review");
	expect(api.requests.review).toHaveLength(1);
});

test("editing a previously approved version revokes its whole-version decision", { tag: "@p1" }, async ({ page }) => {
	const api = await open(page, { initialProject: useCaseProjectFixture({ reviewState: "approved" }) });
	await expect(status(page)).toHaveValue("approved");
	await status(page).selectOption("needs_review");
	await page.getByRole("button", { name: "Save reviews", exact: true }).click();
	await expect(page.getByRole("status", { name: "Current human review status" })).toContainText("Awaiting human review");
	expect(api.getProject().stage_state.use_cases.approved).toBe(false);
});

for (const [width, height] of [
	[320, 568],
	[390, 844],
	[1488, 900],
]) {
	test.describe(`Scenario review at ${width} × ${height}`, () => {
		const touch = width < 800;
		test.use({ viewport: { width, height }, hasTouch: touch });

		test("keeps the second scenario identifiable while changing and saving only its status", async ({ page }, testInfo) => {
			const project = useCaseProjectFixture();
			const [first, second] = project.current_snapshots.use_cases.payload.coverage_plan[0].scenarios;
			const title = "Complete express checkout with a saved payment method when the customer’s card is";
			first.title = `${title} valid`;
			second.title = `${title} declined`;
			const api = await open(page, { initialProject: project });
			const region = page.getByRole("region", { name: "Use case scenarios table", exact: true });
			await expect(region).toHaveAttribute("tabindex", "0");
			const table = region.getByRole("table", { name: "Use case scenarios by requirement", exact: true });
			const decision = page.getByRole("combobox", { name: `Review status for ${second.id}`, exact: true });
			const row = table.getByRole("row").filter({ has: decision });
			const identity = row.getByRole("rowheader");
			const preview = row.getByRole("button", { name: `Review ${second.id}: ${second.title}`, exact: true });
			await expect(identity).toHaveText(second.id);
			await expect(decision).toHaveValue("needs_review");
			await expect(counts(page)).toHaveText("0 of 4 approved · Showing 4 scenarios");
			await row.evaluate((element) => element.scrollIntoView({ block: "center", behavior: "instant" }));
			await preview.press("Tab");
			await expect(decision).toBeFocused();
			await page.keyboard.press("a");
			await expect(decision).toHaveValue("approved");
			await expect(decision).toBeFocused();
			await expect(decision).toHaveCSS("outline-style", "solid");
			await expect(row.getByText("Unsaved", { exact: true })).toBeVisible();
			await expect(counts(page)).toBeVisible();
			await expect(counts(page)).toHaveAttribute("aria-atomic", "true");
			await expect(counts(page)).toHaveText("1 unsaved review · 0 of 4 approved at last save · Showing 4 scenarios");
			for (const item of [identity, preview, decision]) await expect(item).toBeInViewport({ ratio: 1 });
			expect(await region.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);
			if (touch) {
				expect((await decision.boundingBox()).height).toBeGreaterThanOrEqual(44);
				const text = preview.getByText(second.title, { exact: true });
				expect(await text.evaluate((element) => element.scrollHeight - element.clientHeight)).toBeLessThanOrEqual(1);
			}
			expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
			await page.screenshot({ path: testInfo.outputPath(`scenario-second-row-${width}.png`) });
			const results = await new AxeBuilder({ page }).include(".scenario-table-scroll").analyze();
			expect(results.violations).toEqual([]);
			await expect(status(page)).toHaveValue("needs_review");
			expect(api.requests.review).toHaveLength(0);
			const save = page.getByRole("button", { name: "Save reviews", exact: true });
			if (touch) await save.tap();
			else await save.press("Enter");
			await expect(page.getByRole("status", { name: "Review outcome" })).toHaveText("Scenario reviews saved.");
			await expect(counts(page)).toHaveText("1 of 4 approved · Showing 4 scenarios");
			expect(api.requests.review).toHaveLength(1);
			expect(api.requests.review[0].payload.scenario_reviews).toEqual([
				{ requirement_id: second.requirement_id, scenario_id: second.id, status: "approved", quality_flags: [] },
			]);
			await expect(status(page)).toHaveValue("needs_review");
			await expect(decision).toHaveValue("approved");
		});
	});
}

test("column dividers support pointer and keyboard resizing without losing drafts", async ({ page }) => {
	await page.setViewportSize({ width: 1488, height: 900 });
	const api = await open(page);
	await status(page).selectOption("approved");
	const dividers = page.getByRole("separator", { name: "Resize Title / objective column", exact: true });
	const divider = dividers.first();
	const headers = page.getByRole("columnheader", { name: /^Title \/ objective/ });
	const header = headers.first();
	const table = page.getByRole("table", { name: "Use case scenarios by requirement", exact: true });
	await divider.scrollIntoViewIfNeeded();
	const tableWidth = (await table.boundingBox()).width;
	await expect(table.getByRole("separator")).toHaveCount(3);
	await expect(page.getByRole("separator", { name: "Resize Quality flags column", exact: true })).toHaveCount(0);
	const before = (await header.boundingBox()).width;
	const neighborWidth = (await table.getByRole("columnheader", { name: /^Review status/ }).boundingBox()).width;
	const box = await divider.boundingBox();
	await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
	await page.mouse.down();
	await page.mouse.move(box.x + box.width / 2 + 100, box.y + box.height / 2, { steps: 5 });
	await page.mouse.up();
	expect((await header.boundingBox()).width).toBeCloseTo(before + Math.min(100, neighborWidth - 150), 0);
	expect((await table.boundingBox()).width).toBeCloseTo(tableWidth, 0);
	await divider.focus();
	await page.keyboard.press("Home");
	await expect(divider).toHaveAttribute("aria-valuenow", "200");
	await page.keyboard.press("ArrowRight");
	await expect(divider).toHaveAttribute("aria-valuenow", "210");
	await expect(status(page)).toHaveValue("approved");
	expect((await table.boundingBox()).width).toBeCloseTo(tableWidth, 0);
	const search = page.getByRole("searchbox", { name: "Search use cases", exact: true });
	await search.fill("supervisor");
	await expect(dividers).toHaveCount(1);
	await divider.focus();
	await page.keyboard.press("ArrowRight");
	await search.fill("");
	await expect(dividers).toHaveCount(1);
	await expect(dividers.first()).toHaveAttribute("aria-valuenow", "220");
	await expect(status(page)).toHaveValue("approved");
	expect(api.requests.review).toHaveLength(0);
	await page.getByRole("button", { name: "Discard edits", exact: true }).click();
	await page.reload();
	await expect(divider).toHaveAttribute("aria-valuenow", "220");
	await page.setViewportSize({ width: 390, height: 844 });
	expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test("a queued column measurement is safe after leaving Use Cases", { tag: "@p1" }, async ({ page }) => {
	await page.addInitScript(() => {
		const pending = [];
		window.ResizeObserver = class extends window.ResizeObserver {
			constructor(callback) {
				super(callback);
				this.deliver = () => callback([], this);
			}
			observe(target, options) {
				if (target.matches("thead th")) this.measuresHeaders = true;
				super.observe(target, options);
			}
			disconnect() {
				super.disconnect();
				if (this.measuresHeaders) pending.push(this.deliver);
			}
		};
		// Simulate a notification that was already queued when the observer disconnected.
		window.deliverDisconnectedMeasurements = () => {
			const callbacks = pending.splice(0);
			for (const callback of callbacks) callback();
			return callbacks.length;
		};
	});
	const errors = [];
	page.on("pageerror", (error) => errors.push(error.message));
	await open(page);
	const table = page.getByRole("table", { name: "Use case scenarios by requirement", exact: true });
	await expect(table).toBeVisible();
	await page.getByRole("link", { name: "Home", exact: true }).click();
	await expect(page).toHaveURL(/\/$/);
	await expect(table).toHaveCount(0);
	expect(await page.evaluate(() => window.deliverDisconnectedMeasurements())).toBeGreaterThan(0);
	expect(errors).toEqual([]);
});

test("quality dropdown does not expand rows and restores focus on Escape", async ({ page }) => {
	await open(page);
	const trigger = page.getByRole("button", { name: `Quality flags for ${scenarioId}`, exact: true });
	const row = page.getByRole("row").filter({ has: trigger });
	const height = (await row.boundingBox()).height;
	await trigger.click();
	const group = page.getByRole("group", { name: `Quality flags for ${scenarioId}`, exact: true });
	await expect(group).toBeVisible();
	await group.getByRole("checkbox", { name: "Duplicate", exact: true }).check();
	expect((await row.boundingBox()).height).toBe(height);
	await page.keyboard.press("Escape");
	await expect(group).not.toBeVisible();
	await expect(trigger).toBeFocused();
	await expect(trigger).toContainText("Quality flags (1)");
	await trigger.click();
	await page.setViewportSize({ width: 390, height: 844 });
	await expect(group).not.toBeVisible();
});

test("requirement headings replace repeated cells and filtering preserves cross-group drafts", async ({ page }) => {
	const api = await open(page);
	await expect(page.getByRole("table")).toHaveCount(1);
	await expect(page.locator(".scenario-group-heading")).toHaveCount(2);
	await expect(page.getByRole("columnheader", { name: /^Source requirement/ })).toHaveCount(0);
	await expect(page.locator(".scenario-group-heading").first()).toContainText("REQ-101");
	await expect(page.getByText("Customers can complete express checkout with a saved payment method.", { exact: true })).toHaveCount(1);
	await expect(page.locator(".scenario-review-row").getByRole("rowheader")).toHaveText([
		"REQ-101-SCN-01",
		"REQ-101-SCN-02",
		"REQ-202-SCN-01",
		"REQ-202-SCN-02",
	]);
	await status(page).selectOption("approved");
	const search = page.getByRole("searchbox", { name: "Search use cases", exact: true });
	await search.fill("supervisor");
	await expect(page.locator(".scenario-group-heading")).toHaveCount(1);
	await expect(page.locator(".scenario-group-heading").first()).toContainText("REQ-202");
	await page.getByRole("combobox", { name: "Review status for REQ-202-SCN-01", exact: true }).selectOption("request_changes");
	await search.fill("");
	await expect(status(page)).toHaveValue("approved");
	await page.getByRole("button", { name: "Save reviews", exact: true }).click();
	await expect(page.getByRole("status", { name: "Review outcome" })).toHaveText("Scenario reviews saved.");
	expect(api.requests.review[0].payload.scenario_reviews).toEqual([
		{ requirement_id: "REQ-101", scenario_id: "REQ-101-SCN-01", status: "approved", quality_flags: [] },
		{ requirement_id: "REQ-202", scenario_id: "REQ-202-SCN-01", status: "request_changes", quality_flags: [] },
	]);
	await page.getByRole("combobox", { name: "Filter by review status", exact: true }).selectOption("approved");
	await expect(page.getByRole("table")).toHaveCount(1);
	await expect(page.locator(".scenario-group-heading").first()).not.toContainText(/\d+ use cases?/);
	await search.fill("no matching use case");
	await expect(page.getByRole("table")).toHaveCount(0);
	await expect(page.getByText("No scenarios match these filters.")).toBeVisible();
});

test("long requirement headings and single-row groups wrap without page overflow", async ({ page }) => {
	const project = useCaseProjectFixture();
	const groups = project.current_snapshots.use_cases.payload.coverage_plan;
	groups[0].requirement_text = "Long requirement text ".repeat(30);
	groups[0].scenarios = groups[0].scenarios.slice(0, 1);
	await page.setViewportSize({ width: 390, height: 844 });
	await page.addInitScript(() => localStorage.setItem("tcg.columns.use-cases", JSON.stringify([220, 143, 352, 187, 198])));
	await open(page, { initialProject: project });
	await expect(page.getByText(groups[0].requirement_text.trim(), { exact: true })).toBeVisible();
	await expect(page.locator(".scenario-group-heading").first()).not.toContainText(/\d+ use cases?/);
	await expect(page.getByRole("table", { name: "Use case scenarios by requirement", exact: true }).getByRole("columnheader")).toHaveCount(
		4
	);
	expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test("last internal divider changes Quality flags from the left without moving the outer edge", async ({ page }) => {
	await page.setViewportSize({ width: 1488, height: 900 });
	await open(page);
	const table = page.getByRole("table", { name: "Use case scenarios by requirement", exact: true });
	const divider = table.getByRole("separator", { name: "Resize Review status column", exact: true });
	const flags = table.getByRole("columnheader", { name: "Quality flags", exact: true });
	const original = await table.boundingBox();
	await divider.focus();
	await page.keyboard.press("End");
	expect((await flags.boundingBox()).width).toBeCloseTo(150, 0);
	const resized = await table.boundingBox();
	expect(resized.x + resized.width).toBeCloseTo(original.x + original.width, 0);
	await page.keyboard.press("ArrowRight");
	expect((await flags.boundingBox()).width).toBeCloseTo(150, 0);
	await page.keyboard.press("Home");
	await expect(divider).toHaveAttribute("aria-valuenow", "150");
	expect((await table.boundingBox()).width).toBeCloseTo(original.width, 0);
});

test("older narrow saved widths still fill the table container", async ({ page }) => {
	await page.setViewportSize({ width: 1488, height: 900 });
	await page.addInitScript(() => localStorage.setItem("tcg.columns.use-cases-grouped-v1", JSON.stringify([144, 336, 160, 160])));
	await open(page);
	const table = page.getByRole("table", { name: "Use case scenarios by requirement", exact: true });
	const region = page.getByRole("region", { name: "Use case scenarios table", exact: true });
	const outer = await region.boundingBox();
	const bounds = await table.boundingBox();
	expect(Math.abs(outer.x + outer.width - bounds.x - bounds.width)).toBeLessThanOrEqual(2);
});

test("tables fit browser resizing before and after persisted column edits", async ({ page }) => {
	await page.setViewportSize({ width: 1488, height: 900 });
	await open(page);
	const region = page.getByRole("region", { name: "Use case scenarios table", exact: true });
	const table = region.getByRole("table", { name: "Use case scenarios by requirement", exact: true });
	const checkFit = async () => {
		const width = await region.evaluate((node) => node.clientWidth);
		await expect.poll(async () => Math.abs((await table.boundingBox()).width - width)).toBeLessThan(1);
		await expect(table.getByRole("columnheader")).toHaveCount(4);
		if (width < 800) {
			await expect(table.getByRole("separator")).toHaveCount(0);
			const row = table.getByRole("row").filter({ has: status(page) });
			const stacked = await row.evaluate((element) => {
				const boxes = Array.from(element.cells, (cell) => cell.getBoundingClientRect());
				return boxes.every((box, index) => index === 0 || box.top >= boxes[index - 1].bottom - 1);
			});
			expect(stacked).toBe(true);
		} else {
			await expect(table.getByRole("separator")).toHaveCount(3);
			const widths = await table.getByRole("columnheader").evaluateAll((cells) => cells.map((cell) => cell.getBoundingClientRect().width));
			for (const [i, minimum] of [140, 200, 150, 150].entries()) expect(widths[i]).toBeGreaterThanOrEqual(minimum - 1);
		}
		expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
	};
	for (const width of [1150, 1488]) {
		await page.setViewportSize({ width, height: 900 });
		await checkFit();
	}
	await status(page).selectOption("approved");
	await table.getByRole("separator", { name: "Resize Title / objective column", exact: true }).press("ArrowRight");
	const saved = await page.evaluate(() => localStorage.getItem("tcg.columns.use-cases-grouped-v1"));
	for (const width of [1150, 1800, 390, 320, 1488]) {
		await page.setViewportSize({ width, height: 900 });
		await checkFit();
		await expect(status(page)).toHaveValue("approved");
		expect(await page.evaluate(() => localStorage.getItem("tcg.columns.use-cases-grouped-v1"))).toBe(saved);
	}
	await page.reload();
	await expect(status(page)).toBeVisible();
	await page.setViewportSize({ width: 1150, height: 900 });
	await checkFit();
});

test("requirement ID and text start inline and wrap within the group", async ({ page }) => {
	const project = useCaseProjectFixture();
	project.current_snapshots.use_cases.payload.coverage_plan[0].requirement_text =
		"The system shall allow a user to create a task with a title containing between 1 and 100 characters. ".repeat(4).trim();
	await open(page, { initialProject: project });
	const heading = page.locator(".scenario-group-heading").first();
	for (const width of [1488, 390]) {
		await page.setViewportSize({ width, height: 900 });
		await expect(heading).not.toContainText(/\d+ use cases?/);
		const layout = await heading.evaluate((node) => {
			const id = node.querySelector("strong").getBoundingClientRect();
			const range = document.createRange();
			range.selectNodeContents(node.querySelector("span"));
			const lines = [...range.getClientRects()];
			const bounds = node.getBoundingClientRect();
			return {
				sameLine: Math.abs(id.y - lines[0].y) < 3,
				inline: lines[0].x > id.right,
				wraps: lines.length > 1,
				contained: lines.every((line) => line.left >= bounds.left && line.right <= bounds.right),
			};
		});
		expect(layout).toEqual({ sameLine: true, inline: true, wraps: true, contained: true });
	}
});

for (const width of [390, 1488]) {
	test(
		`separates structural 100 from semantic findings and human approval at ${width}px`,
		{ tag: width === 1488 ? "@p1" : [] },
		async ({ page }) => {
			await page.setViewportSize({ width, height: 900 });
			const project = useCaseProjectFixture();
			project.current_snapshots.use_cases.payload.review = {
				approved: false,
				score: 100,
				threshold: 85,
				structural_checks: { approved: true, score: 100, threshold: 85 },
				semantic_assessment: {
					status: "needs_review",
					assessed_count: 3,
					scenario_count: 4,
					flagged_count: 1,
					summary: "One scenario needs a concrete expected outcome. One semantic assessment is unavailable.",
					items: [
						{
							requirement_id: "REQ-101",
							scenario_id: scenarioId,
							status: "needs_review",
							review_available: true,
							warnings: ["Specify the observable booking result; a category alone does not describe the behavior."],
						},
					],
				},
			};
			const api = await open(page, { initialProject: project });
			const row = page.getByRole("row").filter({ has: status(page) });
			await expect(row).toContainText("1 finding");
			const disclosure = row.getByRole("button", { name: /^Review REQ-101-SCN-01:/ });
			await disclosure.press("Enter");
			await expect(disclosure).toHaveAttribute("aria-expanded", "true");
			await expect(page.getByLabel(`Semantic assessment for ${scenarioId}`)).toContainText("Specify the observable booking result");
			await expect(status(page)).toHaveValue("needs_review");
			await page.getByText("Quality, coverage and review history", { exact: true }).click();
			const quality = page.getByRole("region", { name: "Machine quality review", exact: true });
			await expect(quality).toContainText("Structural checks passed");
			await expect(quality).toContainText("Structural score 100");
			await expect(quality).toContainText("Semantic review requires attention");
			await expect(page.getByRole("main")).not.toContainText("Machine quality check passed");
			await expect(page.getByRole("region", { name: "Human review status", exact: true })).toContainText("Pending human decision");
			expect(api.requests.review).toHaveLength(0);
			expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
			const results = await new AxeBuilder({ page }).include(".use-case-review-workbench").analyze();
			expect(results.violations).toEqual([]);
			await page.getByRole("button", { name: "Approve all", exact: true }).click();
			const warning = page.getByRole("dialog").getByRole("region", { name: "Coverage needs review" });
			await expect(warning).toContainText("REQ-101-SCN-01");
			await expect(warning).toContainText("Specify the observable booking result");
			await expect(page.getByRole("button", { name: "Approve Use Cases", exact: true })).toBeEnabled();
			expect(api.requests.review).toHaveLength(0);
		}
	);
}

test("legacy structural pass leaves semantic assessment unavailable", async ({ page }) => {
	const project = useCaseProjectFixture();
	project.current_snapshots.use_cases.payload.review = {
		approved: true,
		score: 100,
		threshold: 85,
		summary: "Machine quality check passed",
	};
	await open(page, { initialProject: project });
	await page.getByRole("button", { name: /^Review REQ-101-SCN-01:/ }).click();
	await expect(page.getByLabel(`Semantic assessment for ${scenarioId}`)).toContainText("Semantic assessment unavailable");
	await page.getByText("Quality, coverage and review history", { exact: true }).click();
	const quality = page.getByRole("region", { name: "Machine quality review", exact: true });
	await expect(quality).toContainText("Structural score 100");
	await expect(quality).toContainText("Semantic assessment unavailable");
	await expect(page.getByRole("main")).not.toContainText("Machine quality check passed");
});
