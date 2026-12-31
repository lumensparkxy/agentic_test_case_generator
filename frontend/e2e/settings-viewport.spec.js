import { expect, test } from "@playwright/test";
import { seedAuthenticatedSession } from "./support/auth.js";
import { installWorkspaceApi, workspaceSummaryFixture } from "./support/workspace.js";

for (const [width, height] of [
	[568, 320],
	[640, 360],
	[390, 844],
	[1440, 900],
]) {
	test(`integration settings remain reachable at ${width}x${height}`, async ({ page }, testInfo) => {
		await page.setViewportSize({ width, height });
		await installWorkspaceApi(page, { summary: workspaceSummaryFixture() });
		await seedAuthenticatedSession(page);
		await page.goto("/");
		if (width <= 900) await page.getByRole("button", { name: "Open workspace controls" }).click();
		await page.getByRole("button", { name: "Open settings" }).click();
		const dialog = page.getByRole("dialog", { name: "Settings" });
		const tab = dialog.getByRole("tab", { name: "Integrations" });
		const panel = dialog.getByRole("tabpanel");
		const close = dialog.getByRole("button", { name: "Close settings dialog" });
		await tab.click();
		const url = panel.getByRole("textbox", { name: "JIRA base URL" });
		const connect = panel.getByRole("button", { name: "Connect Azure DevOps" });
		await expect(url).toBeVisible();
		const visible = (locator) => expect(locator).toBeInViewport({ ratio: 0.99, timeout: 3000 });
		await visible(close);
		await visible(panel);
		await tab.focus();
		await page.keyboard.press("Tab");
		await page.keyboard.press("Tab");
		await expect(url).toBeFocused();
		await visible(url);
		await visible(panel.getByText("JIRA base URL", { exact: true }));
		await visible(close);
		await page.screenshot({ path: testInfo.outputPath("focused-field.png") });
		await panel.hover();
		await page.mouse.wheel(0, 2000);
		await visible(connect);
		await connect.focus();
		await page.keyboard.press("Tab");
		await expect(close).toBeFocused();
		await visible(close);
		await page.keyboard.press("Enter");
		await expect(dialog).toHaveCount(0);
	});
}
