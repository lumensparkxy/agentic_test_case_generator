import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

// Exercise the same npm scripts as CI. Keep the reporter out of stdout, which
// can also contain npm banners and messages from imported fixtures.
function discover(script) {
	const dir = mkdtempSync(join(tmpdir(), "tcg-p1-"));
	const output = join(dir, "list.json");
	try {
		const [command, ...args] = process.env.npm_execpath ? [process.execPath, process.env.npm_execpath] : ["npm"];
		execFileSync(command, [...args, "run", script, "--", "--list", "--forbid-only", "--reporter=json"], {
			env: { ...process.env, PLAYWRIGHT_JSON_OUTPUT_FILE: output },
			stdio: ["ignore", "ignore", "inherit"],
		});
		const report = JSON.parse(readFileSync(output, "utf8"));
		assert.deepEqual(report.errors, []);
		return collect(report.suites);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

function collect(suites) {
	return suites.flatMap((suite) => [
		...suite.specs.flatMap((spec) =>
			spec.tests.map((run) => ({
				id: JSON.stringify([run.projectId, spec.id]),
				label: [run.projectName, spec.file, spec.title].filter(Boolean).join(" › "),
				tags: spec.tags,
				// In a --list report the result status is "skipped" for every case.
				skipped: run.expectedStatus === "skipped",
			}))
		),
		...collect(suite.suites ?? []),
	]);
}

function checkSelection(all, selected) {
	const expected = new Map();
	const seen = new Set();
	const problems = [];
	for (const item of all) {
		if (!item.tags.includes("p1")) continue;
		if (item.tags.includes("live") || item.tags.includes("target")) {
			problems.push(`Live or target-only case tagged @p1: ${item.label}`);
			continue;
		}
		if (expected.has(item.id)) problems.push(`Duplicate in discovery: ${item.label}`);
		expected.set(item.id, item);
	}
	if (!selected.length) problems.push("Empty offline P1 selection");
	for (const item of selected) {
		if (seen.has(item.id)) problems.push(`Duplicate in P1: ${item.label}`);
		if (!expected.has(item.id)) problems.push(`Unexpected in P1: ${item.label}`);
		if (item.skipped) problems.push(`Skipped in P1: ${item.label}`);
		seen.add(item.id);
	}
	for (const item of expected.values()) {
		if (!seen.has(item.id)) problems.push(`Missing from P1: ${item.label}`);
	}
	if (problems.length) assert.fail(problems.join("\n"));
}

test("the offline P1 gate selects every critical browser case exactly once", (t) => {
	const all = discover("test:e2e");
	const selected = discover("test:e2e:p1:cases");
	checkSelection(all, selected);
	t.diagnostic(`Verified ${selected.length} P1 cases across ${all.length} discovered browser cases`);
});

test("nested cases keep separate identities for each Playwright project", () => {
	const tests = ["desktop", "mobile"].map((projectId) => ({ projectId, projectName: projectId }));
	const spec = { id: "same", title: "checkout", tags: ["p1"], tests };
	const cases = collect([{ specs: [], suites: [{ specs: [spec] }] }]);
	assert.equal(cases.length, 2);
	checkSelection(cases, cases);
	assert.throws(() => checkSelection(cases, cases.slice(0, 1)), /Missing from P1: mobile/);
});

test("the guard rejects empty, omitted, substituted, duplicate and skipped cases", () => {
	const one = { id: "a", label: "first", tags: ["p1"] };
	const two = { id: "b", label: "second", tags: ["p1"] };
	const other = { id: "c", label: "other", tags: ["p10"] };
	const all = [one, two, other];
	checkSelection(all, [two, one]);
	assert.throws(() => checkSelection([], []), /Empty offline P1/);
	assert.throws(() => checkSelection(all, [one]), /Missing from P1: second/);
	assert.throws(() => checkSelection(all, [one, other]), /Unexpected in P1: other.*Missing from P1: second/s);
	assert.throws(() => checkSelection(all, [one, two, two]), /Duplicate in P1: second/);
	assert.throws(() => checkSelection(all, [one, { ...two, skipped: true }]), /Skipped in P1: second/);
});

test("live and target-only cases cannot join the offline P1 gate", () => {
	for (const tag of ["live", "target"]) {
		const item = { id: "a", label: "external", tags: ["p1", tag] };
		assert.throws(() => checkSelection([item], [item]), /Live or target-only case tagged @p1: external/);
	}
});
