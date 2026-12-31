import { expect, test } from "@playwright/test";
import { seedAuthenticatedSession } from "./support/auth.js";
import { createDeferred, installWorkspaceApi, workspaceSummaryFixture } from "./support/workspace.js";

for (const width of [390, 1440]) {
	test(`Settings contains shortcuts and keyboard focus during a rejected save at ${width}px`, async ({ page }) => {
		await page.setViewportSize({ width, height: 844 });
		await installWorkspaceApi(page, { summary: workspaceSummaryFixture() });
		await seedAuthenticatedSession(page);
		const pending = createDeferred();
		await page.route("**/integrations/azure-devops/connection", async (route) => {
			if (route.request().method() !== "POST") return route.fallback();
			await pending.promise;
			return route.fulfill({ status: 422, json: { detail: "Synthetic rejection" } });
		});
		await page.goto("/");
		if (width === 390) await page.getByRole("button", { name: "Open workspace controls" }).click();
		await page.getByRole("button", { name: "Open settings" }).click();
		const dialog = page.getByRole("dialog", { name: "Settings" });
		const search = page.getByRole("searchbox", { name: /Search workspace/ });
		const inside = () => expect.poll(() => dialog.evaluate((node) => node.contains(document.activeElement)), { timeout: 3000 }).toBe(true);
		await dialog.getByRole("tab", { name: "Integrations" }).click();
		const url = dialog.getByRole("textbox", { name: "Azure DevOps organization or project URL" });
		await url.focus();
		for (const shortcut of ["Control+k", "Meta+k"]) {
			await page.keyboard.press(shortcut);
			await expect(url).toBeFocused();
		}
		await page.keyboard.type("https://example.test");
		await expect(search).toHaveValue("");
		await dialog.locator("input[type=password]").last().fill("synthetic");
		const submit = dialog.getByRole("button", { name: "Connect Azure DevOps" });
		await submit.focus();
		try {
			await page.keyboard.press("Enter");
			await expect(dialog.getByRole("button", { name: /Connecting/ })).toBeDisabled({ timeout: 3000 });
			await inside();
		} finally {
			pending.resolve();
		}
		await expect(submit).toBeEnabled();
		await inside();
		for (const key of ["Shift+Tab", "Tab", "Tab"]) {
			await page.keyboard.press(key);
			await inside();
		}
		await page.keyboard.press("Escape");
		await expect(dialog).toHaveCount(0);
		await page.keyboard.press("Control+k");
		await expect(search).toBeFocused();
	});
}
