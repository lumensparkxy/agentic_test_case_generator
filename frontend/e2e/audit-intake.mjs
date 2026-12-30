// Run from a fresh evidence directory via the offline verification harness.
import { writeFile } from "node:fs/promises";
import { chromium, expect } from "@playwright/test";
import config from "../playwright.config.js";
import { installUseCaseReviewApi, USE_CASE_PROJECT_ID, useCaseProjectFixture } from "./support/use-case-review.js";

const baseURL = process.env.E2E_BASE_URL;
if (process.env.TCG_OFFLINE !== "1" || !/^http:\/\/127\.0\.0\.1:\d+$/.test(baseURL)) {
	throw new Error("The intake probe requires an offline loopback workspace.");
}
// The shared auth fixture reads dotenv outside offline mode.
const { seedAuthenticatedSession } = await import("./support/auth.js");
const button = (page, name) => page.getByRole("button", { name, exact: true });
const notes = (page) => page.getByRole("textbox", { name: "Context notes", exact: true });
const capture = async (page, path) => writeFile(path, await page.screenshot(), { flag: "wx" });

async function checkUpload(page) {
	await button(page, "Import requirements").click();
	const upload = page.getByLabel("Requirements file", { exact: true });
	const parse = button(page, "Parse Requirements");
	const name = "discount-rules.md";
	const source = "Only synthetic discount rules here.";
	await upload.setInputFiles({ name, mimeType: "text/markdown", buffer: Buffer.from(source) });
	await expect(parse).toBeEnabled();
	await page.getByRole("radio", { name: "Paste text", exact: true }).check();
	await page.getByLabel("Requirements text", { exact: true }).fill("Different synthetic rules.");
	await page.getByRole("radio", { name: "File upload", exact: true }).check();
	const result = {
		selectedFiles: await upload.evaluate((input) => input.files.length),
		parseEnabled: await parse.isEnabled(),
		previousFileSent: false,
	};
	await capture(page, "file-stale.png");
	if (result.parseEnabled) {
		// Stop at the HTTP boundary. Persist only the comparison result.
		await page.route("**/requirements/parse", (route) => {
			const body = route.request().postData() || "";
			result.previousFileSent = body.includes(`filename="${name}"`) && body.includes(source);
			return route.fulfill({ status: 422, json: { detail: "Synthetic parser stopped here." } });
		});
		await Promise.all([page.waitForResponse("**/requirements/parse"), parse.click()]);
	}
	return result;
}

async function checkContext(first, second, fixtures) {
	const saved = "Saved by tab A. Buyers can pay with card.";
	const draft = "Draft B requires supervisor approval for purchases above 200.";
	await first.route("**/requirements/enrich", (route) => {
		const payload = { notes: route.request().postDataJSON().notes, grounded_context: { artifact_sources: [] } };
		const project = fixtures[0].getProject();
		project.current_revision++;
		project.current_snapshots.context = { snapshot_id: "context-1", stage: "context", version: 1, payload, approved: true };
		project.stage_state.context = { current_snapshot_id: "context-1", version: 1, approved: true, stale: false };
		for (const fixture of fixtures) fixture.setProject(project);
		return route.fulfill({ json: payload });
	});
	await Promise.all([first.reload(), second.goto(`/projects/${USE_CASE_PROJECT_ID}/inputs`)]);
	await notes(first).fill(saved);
	await notes(second).fill(draft);
	await button(first, "Analyze Context").click();
	const evidence = (page) => page.getByRole("heading", { name: "Saved context evidence" }).waitFor();
	await evidence(first);
	const unsaved = second.getByRole("status").filter({ hasText: "Unsaved context on this device." });
	const recovery = {
		draftVisibleAfterSave: (await notes(second).inputValue()) === draft,
		deviceRecoveryIndicated: await unsaved.isVisible(),
	};
	await capture(second, "draft-after-save.png");
	await second.reload();
	await evidence(second);
	recovery.draftRestored = (await notes(second).inputValue()) === draft;
	recovery.earlierDraftOffered = await second.getByText("Context draft from an earlier snapshot", { exact: true }).isVisible();
	await capture(second, "draft-after-reload.png");

	// Clear the sole saved field in the saving tab, independent of recovery in the other tab.
	await notes(first).fill("");
	const cleared = {
		saveInstruction: await first.getByRole("status").filter({ hasText: "Analyze Context to save" }).isVisible(),
		analyzeVisible: await button(first, "Analyze Context").isVisible(),
	};
	await capture(first, "cleared.png");
	await first.reload();
	await evidence(first);
	cleared.blankAfterReload = (await notes(first).inputValue()) === "";
	cleared.originalNoteStillSaved = fixtures[0].getProject().current_snapshots.context.payload.notes === saved;
	return { recovery, cleared };
}

const browser = await chromium.launch(config.use.launchOptions);
try {
	const context = await browser.newContext({ baseURL, viewport: { width: 1440, height: 900 }, serviceWorkers: "block" });
	context.setDefaultTimeout(15_000);
	await context.route("**/*", (route) => {
		const url = new URL(route.request().url());
		if (url.origin === baseURL) return route.continue();
		if (url.pathname.endsWith("/requirement-imports")) return route.fulfill({ json: [] });
		if (url.pathname.endsWith("/knowledge")) return route.fulfill({ json: { entries: [], skills: [], features: {}, revision: "0" } });
		return route.fulfill({ status: 404, json: { detail: "Unmocked endpoint." } });
	});
	const first = await context.newPage();
	const second = await context.newPage();
	const fixtures = [];
	let pageErrors = 0;
	for (const page of [first, second]) {
		page.on("pageerror", () => pageErrors++);
		await seedAuthenticatedSession(page);
		fixtures.push(await installUseCaseReviewApi(page, { initialProject: useCaseProjectFixture({ snapshot: null }) }));
	}
	await first.goto("/");
	await first.getByRole("heading", { name: "Home", exact: true }).waitFor();
	await first.getByRole("link", { name: "Projects", exact: true }).click();
	const projects = first.getByRole("region", { name: "Projects", exact: true });
	await projects.getByRole("link", { name: "Open", exact: true }).click();
	await first.getByRole("navigation", { name: "Project workspaces" }).getByRole("link", { name: "Inputs", exact: true }).click();
	const upload = await checkUpload(first);
	const { recovery, cleared } = await checkContext(first, second, fixtures);
	await writeFile("intake.json", JSON.stringify({ upload, recovery, cleared, pageErrors }, null, 2) + "\n", { flag: "wx" });
} finally {
	await browser.close();
}
