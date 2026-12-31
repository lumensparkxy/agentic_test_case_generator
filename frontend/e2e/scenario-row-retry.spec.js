import { expect, test } from "@playwright/test";
import { seedAuthenticatedSession } from "./support/auth.js";
import { USE_CASE_PROJECT_ID, installUseCaseReviewApi } from "./support/use-case-review.js";

const section = process.env.E2E_PROJECT_WORKSPACES_V2 === "true" ? "review/scenarios" : "use-cases";
const button = (scope, name) => scope.getByRole("button", { name, exact: true });

test("decision validation stays in the dialog and only failed row edits have a retry", async ({ page }) => {
	const api = await installUseCaseReviewApi(page, { reviewScenarios: [{ status: 503 }, {}] });
	await seedAuthenticatedSession(page);
	await page.goto(`/projects/${USE_CASE_PROJECT_ID}/${section}`);
	const dialog = page.getByRole("dialog");
	const retry = button(page, "Retry saving reviews");
	const status = page.getByRole("combobox", { name: "Review status for REQ-101-SCN-01", exact: true });
	await button(page, "Request changes").click();
	await button(dialog, "Request changes").click();
	await expect(dialog.getByRole("alert")).toContainText("Comment required");
	await button(dialog, "Cancel").click();
	await expect(retry).toHaveCount(0);
	await expect(page.getByText(/comment describing the requested changes/)).toHaveCount(0);
	await status.selectOption("approved");
	await expect(retry).toHaveCount(0);
	expect(api.requests.review).toHaveLength(0);
	await button(page, "Save reviews").click();
	await retry.click();
	await expect(page.getByRole("status", { name: "Review outcome" })).toHaveText("Scenario reviews saved.");
	await expect(retry).toHaveCount(0);
	expect(api.requests.review).toHaveLength(2);
	const [original, retried] = api.requests.review;
	expect(original.payload.scenario_reviews).toHaveLength(1);
	expect(retried.payload).toEqual(original.payload);
	expect(retried.headers["x-request-id"]).toBe(original.headers["x-request-id"]);
});
