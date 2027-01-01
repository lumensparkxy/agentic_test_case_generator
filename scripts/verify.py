#!/usr/bin/env python3
"""Inspect the checkout, run offline checks or verify the packaged backend on Python 3.14."""

import argparse
import json
import os
from pathlib import Path
import re
import signal
import subprocess
import sys
from tempfile import TemporaryDirectory

sys.dont_write_bytecode = True
from verification import diagnostics
from verification.browser import PROFILES, browser, settings
from verification.run import Run

ROOT = Path(__file__).resolve().parents[1]


def backend(run: Run, full: bool) -> None:
    python = sys.executable
    for name, args in (
        ("Backend lint", ["-m", "ruff", "check", "backend", "scripts"]),
        ("Backend formatting", ["-m", "ruff", "format", "--check", "backend", "scripts"]),
        ("Harness tests", ["-m", "unittest", "discover", "-s", "scripts", "-p", "test_*.py"]),
    ):
        with run.step(name):
            run.command([python, *args])
    report = run.home / "backend.json"
    with run.step("Backend discovery" if full else "Backend P1") as record:
        try:
            run.command([python, "scripts/run_backend_p1.py", "--report", str(report), *(["--full"] if full else [])])
        finally:
            if report.is_file():
                record["tests"] = json.loads(report.read_text())
        if "tests" not in record:
            raise RuntimeError("Missing backend test report")
    for suite in ("requirements", "generation", "orchestrator"):
        with run.step(f"Strict offline {suite}"):
            run.command([python, f"scripts/evaluate_{suite}.py", "--offline", "--strict"])
    with run.step("OpenAPI export"):
        run.command([python, "scripts/export_openapi.py", "--output", str(run.home / "openapi.json"), "--indent", "0"])
    with run.step("Frontend API contract freshness"):
        run.command([python, "scripts/generate_frontend_api_types.py", "--check"])


def image(run: Run) -> None:
    # The Docker client needs its own context. Do not forward host settings into the container.
    keys = ("PATH", "HOME", "DOCKER_CONFIG", "DOCKER_CONTEXT", "DOCKER_HOST", "DOCKER_TLS_VERIFY", "DOCKER_CERT_PATH", "XDG_RUNTIME_DIR")
    env = {key: os.environ[key] for key in keys if key in os.environ}
    iidfile = run.home / "image.id"
    platform = ["--platform", "linux/amd64"]
    with run.step("Build backend image") as record:
        run.command(["docker", "build", *platform, "--load", "--file", "backend/Dockerfile", "--iidfile", str(iidfile), "."], env=env)
        image_id = iidfile.read_text(encoding="utf-8").strip()
        if not re.fullmatch(r"sha256:[0-9a-f]{64}", image_id):
            raise RuntimeError("Docker did not return a valid image ID")
        record["image_id"] = image_id
    with run.step("Run packaged browser cases"):
        command = ["docker", "run", "--rm", "--pull=never", *platform, "--network", "none", "--shm-size=1g"]
        run.command([*command, image_id, "python", "backend/tests/packaged_runtime.py"], env=env)


def frontend(run: Run, full: bool, workers: int) -> None:
    for script in ("check:e2e:p1", "lint", "format:check", "build"):
        with run.step(f"npm run {script}"):
            args = ["npm", "run", script]
            if script == "build":
                args.extend(["--", "--outDir", str(run.home / "dist")])
            run.command(args, cwd=run.root / "frontend", env=run.env | settings("p1"))
    results = [browser(run, profile, workers) for profile in ("default" if full else "p1", *PROFILES)]
    with run.step("Browser profile coverage"):
        # A feature-gated skip must have actually run in a complementary build.
        passed = {identity for r in results for identity in r["passed"] + r["flaky"]}
        uncovered = {identity for r in results for identity in r["skipped"]} - passed
        if uncovered:
            raise RuntimeError(f"Browser tests skipped in every profile: {', '.join(sorted(uncovered))}")


def loopback_port(url: str) -> int:
    match = re.fullmatch(r"http://(?:127\.0\.0\.1|localhost):(\d{1,5})/?", url)
    if not match or not 1 <= int(match[1]) <= 65535:
        raise argparse.ArgumentTypeError("Use http://127.0.0.1:PORT with a free local port.")
    return int(match[1])


def parse_args():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="action", required=True)
    for name, help_text in (("doctor", "Inspect local tools without installing anything"), ("plan", "Recommend checks for changed files")):
        commands.add_parser(name, help=help_text).add_argument("--base", default="origin/main")
    commands.add_parser("image", help="Build the backend with Docker and run the packaged browser check without network access at runtime")
    ci = commands.add_parser("ci", help="Run one host CI profile")
    ci.add_argument("area", choices=("backend", "frontend"))
    check = commands.add_parser("check", help="Run one offline browser spec with managed Vite")
    check.add_argument("--area", choices=["frontend"], required=True)
    check.add_argument("--spec", required=True, help="Path relative to frontend, e.g. e2e/requirement-source-evidence.spec.js")
    check.add_argument("--profile", choices=["default", *PROFILES], default="default")
    check.add_argument("--base-url", type=loopback_port, default=0, help="Bind a free loopback port instead of choosing one automatically")
    full = commands.add_parser("full", help="Run broader offline discovery, excluding live services and generated runtime proof")
    full.add_argument("--offline", action="store_true", required=True)
    for command in (ci, check, full):
        command.add_argument("--workers", type=int, default=1, help="Browser workers (CI uses one)")
    args = parser.parse_args()
    if getattr(args, "workers", 1) < 1:
        parser.error("--workers must be positive")
    return args


def cancel(signum, frame):
    raise KeyboardInterrupt


def main() -> int:
    args = parse_args()
    if args.action == "doctor":
        return diagnostics.doctor(ROOT, args.base)
    if args.action == "plan":
        return diagnostics.plan(ROOT, args.base)
    signal.signal(signal.SIGTERM, cancel)
    full = args.action == "full"
    name = "full offline" if full else args.action
    if args.action in ("ci", "check"):
        name += f" {args.area}"
    with TemporaryDirectory(prefix="tcg-verify-") as home:
        run = Run(ROOT, name, Path(home))
        code = 1
        try:
            if args.action == "image":
                image(run)
            elif args.action == "check":
                browser(run, args.profile, args.workers, spec=args.spec, port=args.base_url)
            else:
                if full or args.area == "backend":
                    backend(run, full)
                if full or args.area == "frontend":
                    frontend(run, full, args.workers)
            code = 0
        except KeyboardInterrupt:
            print("Verification cancelled.", file=sys.stderr)
            code = 130
        except subprocess.CalledProcessError as exc:
            code = exc.returncode if exc.returncode > 0 else 128 - exc.returncode
            print(f"Check exited with code {code}.", file=sys.stderr)
        except (OSError, RuntimeError, ValueError, subprocess.TimeoutExpired) as exc:
            print(f"Verification failed: {exc}", file=sys.stderr)
        finally:
            run.finish(code)
        return code


if __name__ == "__main__":
    sys.exit(main())
