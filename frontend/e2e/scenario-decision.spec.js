import { expect, test } from "@playwright/test";
import { seedAuthenticatedSession } from "./support/auth.js";
import { USE_CASE_PROJECT_ID, installUseCaseReviewApi } from "./support/use-case-review.js";

const section = process.env.E2E_PROJECT_WORKSPACES_V2 === "true" ? "review/scenarios" : "use-cases";
const button = (scope, name) => scope.getByRole("button", { name, exact: true });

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
