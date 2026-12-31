import { test, expect } from "@playwright/test";
import { seedAuthenticatedSession } from "./support/auth.js";
import { createDeferred, installWorkspaceApi, workspaceSummaryFixture } from "./support/workspace.js";

for (const width of [390, 1440]) {
	test(`integration errors explain rejected settings and recover at ${width}px`, async ({ page }) => {
		await page.setViewportSize({ width, height: 844 });
		await installWorkspaceApi(page, { summary: workspaceSummaryFixture() });
		await seedAuthenticatedSession(page);
		await page.goto("/");
		if (width === 390) await page.getByRole("button", { name: "Open workspace controls" }).click();
		await page.getByRole("button", { name: "Open settings" }).click();
		await page.getByRole("tab", { name: "Integrations" }).click();
		const dialog = page.getByRole("dialog", { name: "Settings" });
		for (const [name, provider, urlLabel] of [
			["JIRA", "jira", "JIRA base URL"],
			["Azure DevOps", "azure-devops", "Azure DevOps organization or project URL"],
		]) {
			let posts = 0;
			const pending = createDeferred();
			await page.route(`**/integrations/${provider}/connection`, async (route) => {
				if (route.request().method() !== "POST") return route.fallback();
				if (++posts === 2) await pending.promise;
				if (posts <= 2) return route.fulfill({ status: 422, json: { detail: "raw synthetic-token rejected" } });
				return route.fulfill({
					json: {
						connected: true,
						connection: { display_name: `${name} test user`, base_url: "https://example.test", organization_url: "https://example.test" },
					},
				});
			});
			const card = dialog.locator(".settings-integration-card").filter({ has: page.getByRole("heading", { name }) });
			const submit = card.getByRole("button", { name: `Connect ${name}` });
			const error = card.getByRole("alert");
			await submit.click();
			await expect(error).toHaveCount(2);
			await expect(error.first()).toHaveText(`Enter your ${urlLabel}.`);
			await expect(card.getByRole("textbox", { name: urlLabel })).toBeFocused();
			expect(posts).toBe(0);
			await card.getByRole("textbox", { name: urlLabel }).fill("https://example.test");
			await expect(error).toHaveCount(1);
			const token = card.getByLabel(name === "JIRA" ? "JIRA API token" : "Azure DevOps PAT", { exact: true });
			await token.fill("synthetic-token");
			await expect(error).toHaveCount(0);
			await submit.click();
			await expect(error).toContainText(`Could not connect to ${name}`);
			await expect(dialog).not.toContainText("synthetic-token");
			await token.fill("retry");
			await expect(error).toHaveCount(0);
			try {
				await submit.press("Enter");
				const connecting = card.getByRole("button", { name: /Connecting/ });
				await expect(connecting).toBeDisabled();
				await dialog.getByRole("tab", { name: "Workflow tuning" }).press("Enter");
				await expect(card).toHaveCount(0);
				await dialog.getByRole("tab", { name: "Integrations" }).press("Enter");
				await expect(connecting).toBeDisabled();
			} finally {
				pending.resolve();
			}
			await expect(error).toContainText(`Could not connect to ${name}`);
			await expect(dialog.getByRole("alert")).toHaveCount(1);
			await expect(dialog).not.toContainText("synthetic-token");
			expect(posts).toBe(2);
			await token.fill("replacement");
			await expect(error).toHaveCount(0);
			await submit.click();
			await expect(card).toContainText(`${name} test user`);
			await expect(error).toHaveCount(0);
			expect(posts).toBe(3);
		}
	});
}
