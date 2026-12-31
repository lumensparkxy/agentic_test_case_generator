import { expect, test } from "@playwright/test";
import { seedAuthenticatedSession } from "./support/auth.js";
import { createDeferred, installWorkspaceApi, workspaceSummaryFixture } from "./support/workspace.js";

test("Settings follows the visible tab orientation and keeps drafts and focus across resizes", async ({ page }, testInfo) => {
	const portrait = { width: 320, height: 568 };
	await page.setViewportSize(portrait);
	await installWorkspaceApi(page, { summary: workspaceSummaryFixture() });
	await page.route("**/me/knowledge", (route) => route.fulfill({ json: { entries: [], skills: [], features: {}, revision: "0" } }));
	await seedAuthenticatedSession(page);
	await page.goto("/");
	const trigger = page.getByRole("button", { name: "Open settings" });
	const dialog = page.getByRole("dialog", { name: "Settings" });
	const tabs = dialog.getByRole("tablist", { name: "Settings sections" });
	const panel = dialog.getByRole("tabpanel");
	const selected = tabs.getByRole("tab", { selected: true });
	const expectOrientation = async (orientation) => {
		await expect(tabs).toHaveAttribute("aria-orientation", orientation);
		await expect(tabs).toHaveCSS("flex-direction", orientation === "vertical" ? "column" : "row");
	};
	const expectSection = async (name) => {
		await expect(selected).toHaveAccessibleName(name);
		await expect(selected).toBeFocused();
		await expect(selected).toBeInViewport({ ratio: 0.99 });
		await expect(selected).not.toHaveCSS("outline-style", "none");
		await expect(panel).toHaveAccessibleName(name);
	};
	const move = async (key, name) => {
		await page.keyboard.press(key);
		await expectSection(name);
	};

	await page.getByRole("button", { name: "Open workspace controls" }).press("Enter");
	await trigger.press("Enter");
	await expect(dialog.getByRole("button", { name: "Close settings dialog" })).toBeFocused();
	await expectOrientation("vertical");
	await move("Tab", "Workflow tuning");
	await move("ArrowUp", "Personal knowledge");
	await move("ArrowDown", "Workflow tuning");
	await move("ArrowDown", "Integrations");
	await move("ArrowUp", "Workflow tuning");
	await move("ArrowDown", "Integrations");
	await page.keyboard.press("Tab");
	await expect(panel).toBeFocused();
	const url = panel.getByRole("textbox", { name: "JIRA base URL" });
	const draft = "https://unsaved.example.test";
	await expect(url).toBeVisible();
	await page.keyboard.press("Tab");
	await expect(url).toBeFocused();
	await page.keyboard.type(draft);
	await page.keyboard.press("Shift+Tab");
	await move("Shift+Tab", "Integrations");

	for (const viewport of [
		{ width: 1440, height: 900 },
		{ width: 568, height: 320 },
	]) {
		await page.setViewportSize(viewport);
		await expectOrientation("horizontal");
		await expectSection("Integrations");
		await expect(url).toHaveValue(draft);
		await move("ArrowLeft", "Workflow tuning");
		await move("ArrowRight", "Integrations");
		await expect(url).toHaveValue(draft);
	}
	await page.setViewportSize(portrait);
	await expectOrientation("vertical");
	await expectSection("Integrations");
	await move("ArrowDown", "Personal knowledge");
	await move("ArrowUp", "Integrations");
	await expect(url).toHaveValue(draft);
	await page.screenshot({ path: testInfo.outputPath("settings-portrait-keyboard.png") });
	await page.keyboard.press("Tab");
	await expect(panel).toBeFocused();
	await page.keyboard.press("Escape");
	await expect(dialog).toHaveCount(0);
	await expect(trigger).toBeVisible();
	await expect(trigger).toBeFocused();
});

for (const width of [390, 1440]) {
	test(`Settings contains shortcuts and keyboard focus during a rejected save at ${width}px`, async ({ page }) => {
		await page.setViewportSize({ width, height: 844 });
		await installWorkspaceApi(page, { summary: workspaceSummaryFixture() });
		await seedAuthenticatedSession(page);
		await page.goto("/");
		if (width === 390) await page.getByRole("button", { name: "Open workspace controls" }).click();
		await page.getByRole("button", { name: "Open settings" }).click();
		const dialog = page.getByRole("dialog", { name: "Settings" });
		const search = page.getByRole("searchbox", { name: /Search workspace/ });
		const inside = () => expect.poll(() => dialog.evaluate((node) => node.contains(document.activeElement)), { timeout: 3000 }).toBe(true);
		await dialog.getByRole("tab", { name: "Integrations" }).click();
		for (const [name, provider, urlLabel, tokenLabel] of [
			["JIRA", "jira", "JIRA base URL", "JIRA API token"],
			["Azure DevOps", "azure-devops", "Azure DevOps organization or project URL", "Azure DevOps PAT"],
		]) {
			const pending = createDeferred();
			const attempts = [];
			const secret = `synthetic-${provider}-token`;
			const replacement = `replacement-${provider}-token`;
			await page.route(`**/integrations/${provider}/connection`, async (route) => {
				if (route.request().method() !== "POST") return route.fallback();
				const body = route.request().postDataJSON();
				attempts.push(body.api_token ?? body.personal_access_token);
				if (attempts.length === 1) {
					await pending.promise;
					return route.fulfill({ status: 422, json: { detail: `Rejected credential: ${secret}` } });
				}
				return route.fulfill({
					json: {
						connected: true,
						connection: { display_name: `${name} reviewer`, base_url: body.base_url, organization_url: body.organization_url },
					},
				});
			});
			const card = dialog.locator(".settings-integration-card").filter({ has: page.getByRole("heading", { name }) });
			const url = card.getByRole("textbox", { name: urlLabel, exact: true });
			const token = card.getByLabel(tokenLabel, { exact: true });
			await url.focus();
			for (const shortcut of ["Control+k", "Meta+k"]) {
				await page.keyboard.press(shortcut);
				await expect(url).toBeFocused();
			}
			await page.keyboard.type("https://example.test");
			await expect(search).toHaveValue("");
			await token.fill(secret);
			const submit = card.getByRole("button", { name: `Connect ${name}`, exact: true });
			await submit.focus();
			try {
				await page.keyboard.press("Enter");
				await expect(card.getByRole("button", { name: /Connecting/ })).toBeDisabled({ timeout: 3000 });
				await expect(card.getByRole("alert")).toHaveCount(0);
				await inside();
			} finally {
				pending.resolve();
			}
			await expect(submit).toBeEnabled();
			await expect(card.getByRole("alert")).toContainText(`Could not connect to ${name}`);
			await expect(dialog).not.toContainText(secret);
			await expect(token).toHaveValue(secret);
			await expect(url).toHaveValue("https://example.test");
			await inside();
			for (const key of ["Shift+Tab", "Tab", "Tab"]) {
				await page.keyboard.press(key);
				await inside();
			}
			await token.fill(replacement);
			await expect(card.getByRole("alert")).toHaveCount(0);
			await submit.press("Enter");
			await expect(card).toContainText(`${name} reviewer`);
			await expect(dialog).not.toContainText(replacement);
			expect(attempts).toEqual([secret, replacement]);
		}
		await page.keyboard.press("Escape");
		await expect(dialog).toHaveCount(0);
		await page.keyboard.press("Control+k");
		await expect(search).toBeFocused();
	});
}
