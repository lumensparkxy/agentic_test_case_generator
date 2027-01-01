import { test, expect } from "@playwright/test";
import { seedAuthenticatedSession } from "./support/auth.js";
import { expectVisuallyContained, settleLayout } from "./support/layout.js";
import { createDeferred, installWorkspaceApi, workspaceSummaryFixture } from "./support/workspace.js";

const providers = [
	["JIRA", "jira"],
	["Azure DevOps", "azure-devops"],
];
for (const [width, height] of [
	[320, 568],
	[1440, 844],
]) {
	for (const [name, provider] of providers) {
		test(`failed ${name} disconnect keeps the account and offers keyboard retry at ${width}px`, async ({ page }, testInfo) => {
			await page.setViewportSize({ width, height });
			await installWorkspaceApi(page, { summary: workspaceSummaryFixture() });
			await seedAuthenticatedSession(page);
			const deletes = [];
			for (const [label, id] of providers) {
				let connected = true;
				const connection = {
					display_name: `${label} test user`,
					base_url: "https://example.test",
					organization_url: "https://example.test",
				};
				await page.route(`**/integrations/${id}/connection`, (route) => {
					if (route.request().method() === "GET") {
						return route.fulfill({ json: { connected, connection: connected ? connection : null } });
					}
					expect(route.request().method()).toBe("DELETE");
					deletes.push(id);
					if (deletes.length === 1) return route.fulfill({ status: 503, json: { detail: "Refused synthetic-secret-682" } });
					connected = false;
					return route.fulfill({ status: 204 });
				});
			}
			await page.goto("/");
			if (width <= 390) await page.getByRole("button", { name: "Open workspace controls" }).click();
			await page.getByRole("button", { name: "Open settings" }).click();
			const dialog = page.getByRole("dialog", { name: "Settings" });
			await dialog.getByRole("tab", { name: "Integrations" }).click();
			const panel = dialog.getByRole("tabpanel");
			const cardFor = (label) => panel.locator(".settings-integration-card").filter({ has: page.getByRole("heading", { name: label }) });
			const card = cardFor(name);
			const otherName = name === "JIRA" ? "Azure DevOps" : "JIRA";
			const other = cardFor(otherName);
			const error = card.getByRole("alert");
			const retry = card.getByRole("button", { name: `Retry disconnect ${name}`, exact: true });
			await card.getByRole("button", { name: `Disconnect ${name}`, exact: true }).press("Enter");
			await expect(error).toContainText(name);
			await expect(page.locator("body")).not.toContainText("synthetic-secret-682");
			await expect(card.getByText("Connected", { exact: true })).toBeVisible();
			await expect(card).toContainText(`${name} test user`);
			await expect(retry).toBeFocused();
			for (const item of [error, retry]) {
				await expect(item).toBeInViewport({ ratio: 0.99 });
				await expectVisuallyContained(item, panel);
			}
			await expect(other.getByRole("alert")).toHaveCount(0);
			await expect(other.getByRole("button", { name: `Disconnect ${otherName}`, exact: true })).toBeEnabled();
			expect(deletes).toEqual([provider]);
			await page.screenshot({ path: testInfo.outputPath(`${provider}-disconnect-retry-${width}.png`) });
			await page.keyboard.press("Enter");
			await expect(card.getByText("Not connected", { exact: true })).toBeVisible();
			await expect(card.getByRole("button", { name: `Connect ${name}`, exact: true })).toBeEnabled();
			await expect(card).not.toContainText(`${name} test user`);
			await expect(error).toHaveCount(0);
			await expect(retry).toHaveCount(0);
			await expect(other).toContainText(`${otherName} test user`);
			await expect(other.getByText("Connected", { exact: true })).toBeVisible();
			expect(deletes).toEqual([provider, provider]);
		});
	}
}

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
				if (++posts <= 4) {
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
			await page.keyboard.press("Tab");
			await expect(submit).toBeFocused();
			await page.keyboard.press("Enter");
			await expect(error).toContainText(`Could not connect to ${name}`);
			await expect(dialog).not.toContainText("synthetic-token");
			await expect(submit).toBeFocused();
			await expect(submit).toHaveAccessibleDescription(await error.innerText());
			await expect(submit).toBeEnabled();
			for (const target of [error, submit]) {
				await expect(target).toBeInViewport({ ratio: 0.99 });
				await expectVisuallyContained(target, panel);
			}
			await page.keyboard.press("Shift+Tab");
			await expect(token).toBeFocused();
			expect(posts).toBe(1);

			// A pending action stays in the tab order but cannot submit a second request.
			await token.fill("retry-2");
			await expect(error).toHaveCount(0);
			pending = createDeferred();
			try {
				await page.keyboard.press("Tab");
				await page.keyboard.press("Enter");
				const connecting = card.getByRole("button", { name: /Connecting/ });
				await expect(connecting).toHaveAttribute("aria-disabled", "true");
				await expect(connecting).toBeFocused();
				await page.keyboard.press("Enter");
				await page.keyboard.press("Shift+Tab");
				await expect(token).toBeFocused();
			} finally {
				pending.resolve();
			}
			await expect(error).toContainText(`Could not connect to ${name}`);
			await expect(token).toBeFocused();
			await expect(token).toHaveValue("retry-2");
			expect(posts).toBe(2);
			for (const [attempt, timing] of [
				[3, "after-return"],
				[4, "while-away"],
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
			expect(posts).toBe(5);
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
