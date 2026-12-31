import { test, expect } from "@playwright/test";
import { seedAuthenticatedSession } from "./support/auth.js";
import { expectVisuallyContained, settleLayout } from "./support/layout.js";
import { createDeferred, installWorkspaceApi, workspaceSummaryFixture } from "./support/workspace.js";

for (const [width, height] of [
	[320, 568],
	[390, 844],
	[1440, 844],
]) {
	test(`integration errors explain rejected settings and recover at ${width}px`, async ({ page }, testInfo) => {
		await page.setViewportSize({ width, height });
		await installWorkspaceApi(page, { summary: workspaceSummaryFixture() });
		await seedAuthenticatedSession(page);
		await page.goto("/");
		if (width <= 390) await page.getByRole("button", { name: "Open workspace controls" }).click();
		await page.getByRole("button", { name: "Open settings" }).click();
		const dialog = page.getByRole("dialog", { name: "Settings" });
		const panel = dialog.getByRole("tabpanel");
		const integrations = dialog.getByRole("tab", { name: "Integrations" });
		const workflow = dialog.getByRole("tab", { name: "Workflow tuning" });
		await integrations.click();
		for (const [name, provider, urlLabel] of [
			["JIRA", "jira", "JIRA base URL"],
			["Azure DevOps", "azure-devops", "Azure DevOps organization or project URL"],
		]) {
			let posts = 0;
			let pending;
			const path = `/integrations/${provider}/connection`;
			await page.route(`**${path}`, async (route) => {
				if (route.request().method() !== "POST") return route.fallback();
				if (++posts <= 3) {
					if (pending) await pending.promise;
					return route.fulfill({ status: 422, json: { detail: "raw synthetic-token rejected" } });
				}
				return route.fulfill({
					json: {
						connected: true,
						connection: { display_name: `${name} test user`, base_url: "https://example.test", organization_url: "https://example.test" },
					},
				});
			});
			const card = dialog.locator(".settings-integration-card").filter({ has: page.getByRole("heading", { name }) });
			const submit = card.getByRole("button", { name: `Connect ${name}`, exact: true });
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
			for (const [attempt, timing] of [
				[2, "after-return"],
				[3, "while-away"],
			]) {
				await token.fill(`retry-${attempt}`);
				await expect(error).toHaveCount(0);
				pending = createDeferred();
				let refusal;
				try {
					await submit.press("Enter");
					const connecting = card.getByRole("button", { name: /Connecting/ });
					await expect(connecting).toBeDisabled();
					await workflow.press("Enter");
					await expect(workflow).toBeFocused();
					await expect(card).toHaveCount(0);
					if (timing === "after-return") {
						await integrations.press("Enter");
						await expect(connecting).toBeDisabled();
					} else {
						refusal = page.waitForResponse(
							(response) => response.url().endsWith(path) && response.request().method() === "POST" && response.status() === 422
						);
					}
				} finally {
					pending.resolve();
				}
				if (refusal) {
					await (await refusal).finished();
					await settleLayout(page);
					await expect(workflow).toBeFocused();
					await expect(workflow).toHaveAttribute("aria-selected", "true");
					await expect(dialog.getByRole("alert")).toHaveCount(0);
					await integrations.press("Enter");
				}
				await expect(error).toContainText(`Could not connect to ${name}`);
				await expect(dialog.getByRole("alert")).toHaveCount(1);
				await expect(dialog).not.toContainText("synthetic-token");
				await expect(integrations).toBeFocused();
				await expect(token).toHaveValue(`retry-${attempt}`);
				await expect(submit).toBeEnabled();
				for (const target of [error, submit]) {
					await expect(target).toBeInViewport({ ratio: 0.99 });
					await expectVisuallyContained(target, panel);
				}
				expect(posts).toBe(attempt);
				if (width <= 390 && provider === "azure-devops") await page.screenshot({ path: testInfo.outputPath(`azure-retry-${timing}.png`) });
			}
			await token.fill("replacement");
			await expect(error).toHaveCount(0);
			await submit.click();
			await expect(card).toContainText(`${name} test user`);
			await expect(error).toHaveCount(0);
			expect(posts).toBe(4);
		}
		await panel.focus();
		for (const provider of ["JIRA", "Azure DevOps"]) {
			for (const name of [`Refresh ${provider} status`, `Disconnect ${provider}`]) {
				await page.keyboard.press("Tab");
				const action = panel.getByRole("button", { name, exact: true });
				await expect(action).toBeFocused();
				await expect(action).toBeInViewport({ ratio: 0.99 });
			}
		}
		await page.keyboard.press("Tab");
		await expect(dialog.getByRole("button", { name: "Close settings dialog" })).toBeFocused();
	});
}
