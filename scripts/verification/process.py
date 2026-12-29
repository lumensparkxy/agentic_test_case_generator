"""Run checks in private process groups so cancellation cannot stop a user's server."""

import os
import signal
import subprocess
import time
from pathlib import Path


def stop(process: subprocess.Popen) -> None:
    """Terminate an owned session, including npm's descendants."""
    try:
        os.killpg(process.pid, signal.SIGTERM)
        deadline = time.monotonic() + 3
        while time.monotonic() < deadline:
            process.poll()
            os.killpg(process.pid, 0)
            time.sleep(0.05)
        os.killpg(process.pid, signal.SIGKILL)
    except ProcessLookupError:
        pass
    process.wait(timeout=3)


def execute(command: list[str], cwd: Path, env: dict[str, str]) -> int:
    child = subprocess.Popen(command, cwd=cwd, env=env, start_new_session=True)
    try:
        return child.wait()
    finally:
        # A wrapper (e.g. npm) can die before its browser workers.
        stop(child)
