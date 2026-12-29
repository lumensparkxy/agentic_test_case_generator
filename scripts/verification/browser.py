"""Offline Playwright profiles. Use the existing npm selectors and configured retries."""

import json
from pathlib import Path
import re

from .diagnostics import chromium_available
from .run import Run
from .server import vite

PROFILES = {
    "workspace": [
        "e2e/workspace-shell.spec.js",
        "e2e/intake-workspace.spec.js",
        "e2e/reviewed-design-workspaces.spec.js",
        "e2e/grouped-review-findings.spec.js",
        "e2e/saved-file-report.spec.js",
    ],
    "continuation": [
        "e2e/approval-continuation.spec.js",
        "e2e/saved-approval-continuation.spec.js",
        "e2e/requirement-extraction-admission.spec.js",
        "e2e/project-sync-admission.spec.js",
        "e2e/project-sync-suite-review.spec.js",
        "e2e/project-sync-rebind.spec.js",
        "e2e/selected-case-repair.spec.js",
        "e2e/scoped-scenario-refresh.spec.js",
        "e2e/scoped-impact-application.spec.js",
    ],
}


def settings(profile: str) -> dict[str, str]:
    env = {
        "VITE_API_BASE": "http://api.invalid",
        "E2E_LIVE": "0",
        "E2E_LOCAL_WORKBENCH": "0",
    }
    for prefix in ("E2E", "VITE"):
        env[f"{prefix}_PROJECT_WORKSPACES_V2"] = str(profile in PROFILES).lower()
        env[f"{prefix}_APPROVAL_CONTINUATION_ENABLED"] = str(profile == "continuation").lower()
    if profile == "default":
        env.update(
            VITE_FIREBASE_API_KEY="offline-ui-smoke-key",
            E2E_FIREBASE_FIXTURE_API_KEY="offline-ui-smoke-key",
            VITE_FIREBASE_AUTH_DOMAIN="offline-ui-smoke.example.test",
            VITE_FIREBASE_PROJECT_ID="demo-offline-ui-smoke",
            VITE_FIREBASE_APP_ID="1:12345:web:0000000000000000000000",
            VITE_FIREBASE_ENABLE_GOOGLE_AUTH="true",
            VITE_FIREBASE_ENABLE_MICROSOFT_AUTH="true",
            VITE_FIREBASE_ENABLE_APPLE_AUTH="true",
        )
    return env


def selection(frontend: Path, profile: str, spec: str | None) -> list[str]:
    if profile == "p1":
        return ["npm", "run", "test:e2e:p1:cases", "--"]
    paths = [spec] if spec else PROFILES.get(profile, [])
    excluded = ["live", "target"]
    if spec:
        # Two specs contain tests for both builds. A focused run has no companion build.
        excluded.append("workspace-only" if profile == "default" else "legacy-only")
    args = ["npm", "run", "test:e2e", "--", "--grep-invert", rf"(?:^|\s)@({'|'.join(excluded)})(?=\s|$)"]
    for path in paths:
        resolved = (frontend / path).resolve()
        if not resolved.is_relative_to((frontend / "e2e").resolve()) or not resolved.is_file() or not path.endswith(".spec.js"):
            raise ValueError("Expected an existing e2e/*.spec.js under frontend/")
        # Playwright interprets each path as a regex. Restrict it to this exact file.
        args.append("^" + re.escape(str(resolved)) + "$")
    return args


def outcomes(suites: list[dict], profile: str, scoped: bool) -> tuple[dict[str, list[str]], list[str]]:
    groups = {"passed": [], "failed": [], "skipped": [], "flaky": []}
    unexpected = []
    statuses = {"expected": "passed", "skipped": "skipped", "flaky": "flaky"}
    pending = list(suites)
    while pending:
        suite = pending.pop()
        pending.extend(suite.get("suites", []))
        for spec in suite["specs"]:
            for test in spec["tests"]:
                project = test["projectId"] or "chromium"
                identity = f"{project}:{spec['file']}#{spec['id']}"
                groups[statuses.get(test["status"], "failed")].append(identity)
                if test["status"] == "skipped":
                    gated = profile == "default" and ("workspace-only" in spec["tags"] or f"e2e/{spec['file']}" in PROFILES["continuation"])
                    legacy = profile == "workspace" and "legacy-only" in spec["tags"]
                    if scoped or not (gated or legacy):
                        unexpected.append(identity)
    return groups, unexpected


def browser(run: Run, profile: str, workers: int, *, spec: str | None = None, port: int = 0) -> dict:
    frontend = run.root / "frontend"
    output = run.output / profile
    output.mkdir()
    report = run.home / f"{profile}.json"
    with run.step(f"Playwright {profile}") as record:
        record["diagnostics"] = profile
        args = selection(frontend, profile, spec)
        if not chromium_available(frontend):
            raise FileNotFoundError("Playwright Chromium unavailable. Run npm ci and npx playwright install chromium in frontend.")
        env = run.env | settings(profile)
        env.update(PLAYWRIGHT_JSON_OUTPUT_FILE=str(report), PLAYWRIGHT_HTML_OUTPUT_DIR=str(output / "html"), PLAYWRIGHT_HTML_OPEN="never")
        with vite(frontend, env, output / "vite.log", port) as url:
            env["E2E_BASE_URL"] = url
            print(f"Managed Vite at {url}", flush=True)
            try:
                run.command([*args, f"--workers={workers}", "--reporter=list,html,json", "--output", str(output / "results")], cwd=frontend, env=env)
            finally:
                if report.is_file():
                    record["tests"], unexpected = outcomes(json.loads(report.read_text())["suites"], profile, bool(spec))
        tests = record.get("tests")
        if not tests or not (tests["passed"] or tests["flaky"]) or tests["failed"]:
            raise RuntimeError("No successful browser run recorded. Check the spec path, feature profile and installed Chromium.")
        if unexpected:
            raise RuntimeError(f"Unexpected browser skips: {', '.join(unexpected)}. Check the selected feature profile.")
        return tests
