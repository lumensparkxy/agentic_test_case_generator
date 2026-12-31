import { expect, test } from "@playwright/test";
import { seedAuthenticatedSession } from "./support/auth.js";
import { installWorkspaceApi } from "./support/workspace.js";

test("quick create explains the name limit and keeps a rejected name available for correction", async ({ page }) => {
	const name = "A".repeat(160);
	const api = await installWorkspaceApi(page, {
		createErrorsByName: { [name]: { status: 422, detail: "Choose a different project name." } },
	});
	await seedAuthenticatedSession(page);
	await page.goto("/");
	await page.getByRole("button", { name: "Open QA project menu" }).click();
	const menu = page.getByRole("dialog", { name: "Projects", exact: true });
	const input = menu.getByRole("textbox", { name: "New project" });
	const submit = menu.getByRole("button", { name: "New Project" });
	await input.fill(name + "B");
	await expect(input).toHaveAccessibleDescription("Use 160 characters or fewer.");
	await expect(submit).toBeDisabled();
	await input.press("Enter");
	expect(api.requests.projectCreate).toHaveLength(0);
	await input.fill(name);
	await submit.click();
	await expect(menu.getByRole("alert")).toContainText("Choose a different project name.");
	await expect(input).toBeFocused();
	await expect(input).toHaveValue(name);
	await input.fill("Checkout");
	await expect(menu.getByRole("alert")).toHaveCount(0);
	await input.press("Enter");
	await expect(menu).toHaveCount(0);
	await expect(page).toHaveURL(/projects\/created-project/);
	expect(api.requests.projectCreate.map((r) => r.payload)).toEqual([{ name }, { name: "Checkout" }]);
});
