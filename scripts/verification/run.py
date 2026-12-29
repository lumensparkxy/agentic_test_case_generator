"""Shared subprocess settings and a small, credential-free verification report."""

from contextlib import contextmanager
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time

from . import diagnostics
from .process import execute


def environment(home: Path) -> dict[str, str]:
    # Preserve the provisioned toolchain, never the caller's provider settings.
    cache = Path.home() / "Library/Caches" if sys.platform == "darwin" else Path(os.environ.get("XDG_CACHE_HOME", Path.home() / ".cache"))
    return {
        "PATH": os.environ["PATH"],
        "HOME": str(home),
        # Chromium on Linux falls back to "download" for non-ASCII names in the C locale.
        "LANG": "C.UTF-8" if sys.platform.startswith("linux") else "en_US.UTF-8",
        "CI": "1",
        "TCG_OFFLINE": "1",
        "PYTHON_DOTENV_DISABLED": "1",
        "PYTHONNOUSERSITE": "1",
        "npm_config_offline": "true",
        "PLAYWRIGHT_BROWSERS_PATH": os.environ.get("PLAYWRIGHT_BROWSERS_PATH", str(cache / "ms-playwright")),
        "GEMINI_API_KEY": "ci-dummy-gemini-key",
        "MODEL_NAME": "gemini-3.8-flash",
        "JWT_SECRET_KEY": "ci-dummy-jwt-secret-key-with-enough-length",
        "JWT_ALGORITHM": "HS256",
        "JWT_EXPIRATION_MINUTES": "60",
        "FIREBASE_PROJECT_ID": "ci-firebase-project",
        "BILLING_SHADOW_MODE": "true",
    }


class Run:
    def __init__(self, root: Path, profile: str, home: Path):
        self.root = root
        self.home = home
        self.env = environment(home)
        self.summary = {
            "profile": profile,
            "source": diagnostics.git_state(root),
            "versions": diagnostics.versions(root),
            "excluded": ["live services", "external browser targets", "target-binding proof (opt-in)"],
            "steps": [],
        }
        if profile != "image":
            self.summary["excluded"].append("packaged runtime proof (separate image command)")
        parent = root / "verification-results"
        parent.mkdir(exist_ok=True)
        self.output = Path(tempfile.mkdtemp(dir=parent, prefix=time.strftime("%Y%m%d-%H%M%S-")))
        self.started = time.monotonic()

    @contextmanager
    def step(self, name: str):
        print(f"\n> {name}", flush=True)
        record = {"name": name, "status": "failed"}
        self.summary["steps"].append(record)
        started = time.monotonic()
        try:
            yield record
            record["status"] = "passed"
        except KeyboardInterrupt:
            record["status"] = "cancelled"
            raise
        except FileNotFoundError:
            record["status"] = "unavailable"
            raise
        finally:
            record["seconds"] = round(time.monotonic() - started, 2)

    def command(self, args: list[str], *, cwd: Path | None = None, env: dict | None = None) -> None:
        code = execute(args, cwd or self.root, env or self.env)
        if code:
            raise subprocess.CalledProcessError(code, args)

    def finish(self, code: int) -> None:
        report = self.output / "summary.json"
        self.summary.update(exit_code=code, seconds=round(time.monotonic() - self.started, 2))
        report.write_text(json.dumps(self.summary, indent=2) + "\n", encoding="utf-8")
        for step in self.summary["steps"]:
            counts = " ".join(f"{len(ids)} {key}" for key, ids in step.get("tests", {}).items())
            print(f"{step['status']:11} {step['name']} ({step['seconds']}s) {counts}".rstrip())
        print("Excluded  " + ", ".join(self.summary["excluded"]))
        print(f"Report  {report.relative_to(self.root)}")
