import { expect, test } from "@playwright/test";
import { seedAuthenticatedSession } from "./support/auth.js";
import { USE_CASE_PROJECT_ID, installUseCaseReviewApi } from "./support/use-case-review.js";

const scenarioId = "REQ-101-SCN-01";
const status = (page) => page.getByRole("combobox", { name: `Review status for ${scenarioId}`, exact: true });

test("saving a scenario preserves unsent whole-plan feedback across reload", async ({ page }) => {
	const api = await installUseCaseReviewApi(page);
	await seedAuthenticatedSession(page);
	const section = process.env.E2E_PROJECT_WORKSPACES_V2 === "true" ? "review/scenarios" : "use-cases";
	await page.goto(`/projects/${USE_CASE_PROJECT_ID}/${section}`);
	const feedback = "Cover conversion for a foreign card.";
	const requestChanges = page.getByRole("region", { name: "Use Cases review actions" }).getByRole("button", { name: "Request changes" });
	const dialog = page.getByRole("dialog");
	const comment = dialog.getByRole("textbox", { name: /Review comment/ });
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
