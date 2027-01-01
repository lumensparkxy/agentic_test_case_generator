"""Read-only checkout diagnostics and change-based verification advice."""

from importlib import metadata
import json
import os
from pathlib import Path
import platform
import re
import shlex
import subprocess


def _read(root: Path, *args: str) -> str | None:
    env = {k: os.environ[k] for k in ("PATH", "HOME", "PLAYWRIGHT_BROWSERS_PATH", "XDG_CACHE_HOME") if k in os.environ}
    env.update(GIT_OPTIONAL_LOCKS="0", GIT_NO_LAZY_FETCH="1", GIT_ALLOW_PROTOCOL="", npm_config_offline="true", npm_config_logs_max="0")
    try:
        output = subprocess.check_output(args, cwd=root, env=env, stderr=subprocess.DEVNULL, timeout=10)
        return os.fsdecode(output).rstrip("\n")
    except (OSError, subprocess.SubprocessError) as _:
        return None


def _git(root: Path, *args: str) -> str | None:
    return _read(root, "git", "-c", "core.fsmonitor=false", *args)


def _resolve(root: Path, base: str) -> str | None:
    return _git(root, "rev-parse", "--verify", "--end-of-options", f"{base}^{{commit}}")


def git_state(root: Path, base: str = "origin/main") -> dict:
    commit = _resolve(root, "HEAD")
    branch = _git(root, "branch", "--show-current")
    status = _git(root, "status", "--porcelain", "--untracked-files=normal", "-z")
    ref = _resolve(root, base)
    counts = _git(root, "rev-list", "--left-right", "--count", f"HEAD...{ref}") if ref and commit else None
    ahead, behind = map(int, counts.split()) if counts else (None, None)
    return {
        "branch": branch if branch != "" else "detached",
        "commit": commit,
        "dirty": bool(status) if status is not None else None,
        "base": base,
        "ahead": ahead,
        "behind": behind,
        "remote": "local snapshot only" if counts else "unavailable",
    }


def _manifest(path: Path) -> dict:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError) as _:
        return {}


def versions(root: Path) -> dict[str, str]:
    result = {"python": platform.python_version()}
    for tool in ("git", "node", "npm"):
        output = _read(root, tool, "--version") or ""
        match = re.match(r"(?:git version |v)?(\d+\.\d+\.\d+)", output)
        result[tool] = match[1] if match else "unavailable"
    playwright = _manifest(root / "frontend/node_modules/@playwright/test/package.json").get("version")
    result["playwright"] = playwright if re.fullmatch(r"\d+\.\d+\.\d+", str(playwright)) else "unavailable"
    for name in ("google-adk", "ruff"):
        try:
            result[name] = metadata.version(name)
        except metadata.PackageNotFoundError:
            result[name] = "unavailable"
    return result


def chromium_available(frontend: Path) -> bool:
    # Ask the installed Playwright which headless binary it actually expects.
    probe = """
        const { registry } = require('playwright-core/lib/coreBundle').registry;
        const fs = require('node:fs');
        const shell = registry.findExecutable('chromium-headless-shell');
        fs.accessSync(shell.executablePath(), fs.constants.X_OK);
    """
    return _read(frontend, "node", "-e", probe) is not None


def _package_problem(directory: Path) -> str | None:
    manifest = _manifest(directory / "package.json")
    locked = _manifest(directory / "package-lock.json").get("packages", {})
    dependencies = manifest.get("dependencies", {})
    dev = manifest.get("devDependencies", {})
    if not all(isinstance(group, dict) for group in (dependencies, dev, locked)) or not (dependencies or dev):
        return "Cannot inspect package manifests"
    deps = dependencies | dev
    for name in deps:
        module = f"node_modules/{name}"
        actual = _manifest(directory / module / "package.json").get("version")
        if not actual or not isinstance(locked.get(module), dict) or actual != locked[module].get("version"):
            return f"Missing or stale {name}"
    return None


def _python_problem(root: Path) -> str | None:
    missing = []
    for source in ("backend/requirements.txt", "backend/requirements-dev.txt"):
        try:
            lines = (root / source).read_text(encoding="utf-8").splitlines()
        except (OSError, ValueError) as _:
            return f"Cannot read {source}."
        for line in lines:
            if match := re.match(r"[\w.-]+", line.strip()):
                try:
                    metadata.version(match[0])
                except metadata.PackageNotFoundError:
                    missing.append(match[0])
    if missing:
        return f"Missing Python packages ({', '.join(missing)}). Install both backend requirements files in .venv."
    return None


def doctor(root: Path, base: str = "origin/main") -> int:
    state = git_state(root, base)
    issues = []
    if state["dirty"] is None or not state["commit"]:
        issues.append("Git checkout unavailable. Check Git and the current worktree.")
    else:
        print(state["branch"], state["commit"][:12], "dirty" if state["dirty"] else "clean")
    if state["ahead"] is None:
        issues.append("Local base unavailable. Supply --base with a local ref or refresh the checkout.")
    else:
        print(f"Against {base} (local snapshot only, remote freshness unknown)  ahead {state['ahead']}  behind {state['behind']}")
    tools = versions(root)
    print("  ".join(f"{key} {value}" for key, value in tools.items()))
    if not tools["python"].startswith("3.14.") or not tools["node"].startswith("26.") or tools["npm"] == "unavailable":
        issues.append("Use the CI toolchain with Python 3.14, Node 26 and npm.")

    if problem := _python_problem(root):
        issues.append(problem)
    else:
        print("Direct Python packages present in the active interpreter.")
    for location in ("frontend", "backend/execution_runtime"):
        if problem := _package_problem(root / location):
            issues.append(f"{problem}. Run npm ci in {location}.")
        else:
            print(f"{location} direct packages match the lock.")
    if chromium_available(root / "frontend"):
        print("Matching Playwright Chromium headless shell found.")
    else:
        issues.append("Matching Chromium headless shell unavailable. After npm ci, run npx playwright install chromium in frontend.")
    for issue in issues:
        print(f"- {issue}")
    return int(bool(issues))


def plan(root: Path, base: str = "origin/main") -> int:
    ref = _resolve(root, base)
    common = _git(root, "merge-base", ref, "HEAD") if ref else None
    if not common:
        print("Base or common history unavailable locally. Supply --base with a local ref or refresh the checkout.")
        return 2
    print(f"Comparing from {common[:12]} against local {base}. Remote freshness unknown.")
    paths = set()
    diff = ("diff", "--no-renames", "--name-only", "-z")
    for label, args in (
        ("committed", (*diff, common, "HEAD")),
        ("staged", (*diff, "--cached")),
        ("unstaged", diff),
        ("untracked", ("ls-files", "--others", "--exclude-standard", "-z")),
    ):
        output = _git(root, *args)
        if output is None:
            print(f"Cannot inspect {label} changes.")
            return 2
        files = set(output.split("\0")) - {""}
        print(f"{label} {len(files)}")
        paths.update(files)
    if not paths:
        print("No local changes detected.")
        return 0
    print(f"git diff --check {common[:12]}")
    _recommend(root, paths)
    return 0


def _recommend(root: Path, paths: set[str]) -> None:
    from .browser import PROFILES

    runner = ".venv/bin/python scripts/verify.py"
    checks = set()
    profiles = set()
    image_inputs = {".dockerignore", "backend/Dockerfile", "backend/requirements.txt", "backend/tests/packaged_runtime.py"}
    for path in paths:
        runtime = path.startswith(("backend/execution_runtime/", "backend/plain_english_test_framework/", "schemas/"))
        if runtime or path in image_inputs or path.startswith("backend/app/services/execution_"):
            checks.add(f"Packaged runtime · build and test the backend image via {runner} image")
        if path.startswith((".agents/skills/", "skills-lock.json", "scripts/check_repo_skills")):
            checks.add("Skills · check links and invocation policy, then run node scripts/check_repo_skills.mjs")
        elif path.startswith("docs/") or path.endswith(".md"):
            checks.add("Documentation · check local links and referenced commands.")
        elif runtime:
            checks.add(
                "Execution · run affected compiler tests and npm run test:playwright -- --list in backend/execution_runtime. Verify changed synthetic scenarios."
            )
            profiles.add("backend")
        elif path.startswith(("backend/app/contracts/", "backend/app/routers/", "backend/app/models.py", "backend/app/main.py", "frontend/src/api/")):
            checks.add("API contracts · include OpenAPI export, generated types and affected browser flows.")
            profiles.update(("backend", "frontend"))
        elif path.startswith(("backend/app/", "backend/tests/")):
            profiles.add("backend")
        elif path.startswith("frontend/"):
            profiles.add("frontend")
            if path.startswith("frontend/e2e/") and path.endswith(".spec.js") and (root / path).is_file():
                spec = path.removeprefix("frontend/")
                if spec.startswith("e2e/live-") or spec.endswith("-target.spec.js"):
                    checks.add("Live or target-only checks require separate authorization and setup.")
                    continue
                flags = next((f" --profile {name}" for name, files in PROFILES.items() if spec in files), "")
                checks.add(f"{runner} check --area frontend --spec {shlex.quote(spec)}{flags}")
        else:
            checks.add(f"Shared or uncertain · run both profiles and consider {runner} full --offline")
            profiles.update(("backend", "frontend"))
    if "backend" in profiles:
        checks.add(f"Backend · select affected unit tests and run lint, P1 and strict benchmarks via {runner} ci backend")
    if "frontend" in profiles:
        checks.add(f"Frontend · select affected browser flows and run lint, build and regressions via {runner} ci frontend")
    print("\n".join(sorted(checks)))
