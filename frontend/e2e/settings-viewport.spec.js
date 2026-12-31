import { expect, test } from "@playwright/test";
import { seedAuthenticatedSession } from "./support/auth.js";
import { installWorkspaceApi, workspaceSummaryFixture } from "./support/workspace.js";

const visible = (locator) => expect(locator).toBeInViewport({ ratio: 0.99, timeout: 3000 });

async function expectMissingField(card, label, first = false) {
	const field = card.getByLabel(label, { exact: true });
	const message = `Enter your ${label}.`;
	const alert = card.getByRole("alert").filter({ hasText: message });
	await expect(alert).toHaveText(message);
	await expect(field).toHaveAttribute("aria-invalid", "true");
	await expect(field).toHaveAccessibleDescription(new RegExp(`Enter your ${label}\\.`));
	const descriptions = (await field.getAttribute("aria-describedby")).split(/\s+/);
	expect(descriptions).toContain(await alert.getAttribute("id"));
	if (first) {
		await expect(field).toBeFocused();
		await visible(field);
		await visible(alert);
		const input = await field.boundingBox();
		expect((await alert.boundingBox()).y).toBeGreaterThanOrEqual(input.y + input.height - 1);
	}
}

for (const [width, height] of [
	[320, 568],
	[360, 740],
	[568, 320],
	[640, 360],
	[390, 844],
	[1440, 900],
]) {
	test(`integration settings remain reachable at ${width}x${height}`, async ({ page }, testInfo) => {
		await page.setViewportSize({ width, height });
		await installWorkspaceApi(page, { summary: workspaceSummaryFixture() });
		await seedAuthenticatedSession(page);
		const posts = [];
		page.on("request", (request) => {
			const { pathname } = new URL(request.url());
			if (request.method() === "POST" && pathname.startsWith("/integrations/")) posts.push(pathname);
		});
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
		const expectFit = async () => {
			expect(await panel.evaluate((node) => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
			if (width <= 390) expect(await panel.evaluate((node) => node.clientHeight)).toBeGreaterThan(height * 0.6);
		};
		await expectFit();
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
		if (width <= 390 || width === 1440) {
			for (const [name, urlLabel, emailLabel, tokenLabel] of [
				["JIRA", "JIRA base URL", "JIRA email", "JIRA API token"],
				["Azure DevOps", "Azure DevOps organization or project URL", "Account email (optional)", "Azure DevOps PAT"],
			]) {
				const card = panel.locator(".settings-integration-card").filter({ has: page.getByRole("heading", { name }) });
				const endpoint = card.getByLabel(urlLabel, { exact: true });
				const email = card.getByLabel(emailLabel, { exact: true });
				const token = card.getByLabel(tokenLabel, { exact: true });
				const submit = card.getByRole("button", { name: `Connect ${name}`, exact: true });
				await email.clear();
				await card.getByText(tokenLabel, { exact: true }).click();
				await expect(token).toBeFocused();
				await expect(token).toHaveAttribute("type", "password");
				const permissions = /Project\/team read and Work Items read\/write/;
				if (name === "Azure DevOps") await expect(token).toHaveAccessibleDescription(permissions);
				await page.keyboard.press("Tab");
				await expect(submit).toBeFocused();
				await page.keyboard.press("Enter");
				await expectMissingField(card, urlLabel, true);
				await expectMissingField(card, tokenLabel);
				if (name === "JIRA") await expectMissingField(card, emailLabel);
				else await expect(email).not.toHaveAttribute("aria-invalid", "true");
				await expect(card.getByRole("alert")).toHaveCount(name === "JIRA" ? 3 : 2);
				await expectFit();
				await page.screenshot({ path: testInfo.outputPath(`validation-${name}.png`) });

				await endpoint.fill("   ");
				await token.fill("synthetic-token");
				await submit.press("Enter");
				await expectMissingField(card, urlLabel, true);
				await expect(token).toHaveValue("synthetic-token");
				await expect(dialog).not.toContainText("synthetic-token");
				await endpoint.fill("https://example.test");
				await expect(endpoint).toBeFocused();
				await expect(endpoint).not.toHaveAttribute("aria-invalid", "true");
				if (name === "JIRA") {
					await email.fill("   ");
					await submit.press("Enter");
					await expectMissingField(card, emailLabel, true);
					await expect(token).toHaveValue("synthetic-token");
					await email.fill("reviewer@example.test");
				}
				await token.fill("   ");
				await submit.press("Enter");
				await expectMissingField(card, tokenLabel, true);
				await expect(card.getByRole("alert")).toHaveCount(1);
				await expect(endpoint).toHaveValue("https://example.test");
				if (name === "JIRA") await expect(email).toHaveValue("reviewer@example.test");
				else await expect(token).toHaveAccessibleDescription(permissions);
				await expectFit();
				expect(posts).toEqual([]);
			}
		}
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
