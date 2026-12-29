import { defineConfig } from "@playwright/test";

const baseURL = process.env.E2E_BASE_URL || "http://localhost:5173";

export default defineConfig({
	testDir: "./e2e",
	timeout: 10 * 60 * 1000,
	expect: {
		timeout: 30 * 1000,
	},
	retries: 1,
	forbidOnly: Boolean(process.env.CI),
	workers: process.env.CI ? 1 : undefined,
	reporter: [["list"], ["html", { open: "never" }]],
	use: {
		baseURL,
		headless: true,
		// Mocked routes can still intercept provider requests, but Chromium
		// must not resolve external hosts during an offline verification run.
		launchOptions:
			process.env.TCG_OFFLINE === "1"
				? { args: ["--no-proxy-server", "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost"] }
				: {},
		trace: "on-first-retry",
		screenshot: "only-on-failure",
		video: "retain-on-failure",
	},
});
