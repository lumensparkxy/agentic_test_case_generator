"""Run an isolated loopback Vite server for one offline browser profile."""

from contextlib import contextmanager
from http.client import HTTPConnection, HTTPException
import json
from pathlib import Path
import secrets
import socket
import subprocess
import time

from .process import stop

HOST = "127.0.0.1"


def _available_port(port: int) -> int:
    if not 0 <= port <= 65535:
        raise RuntimeError(f"Invalid loopback port {port}")
    with socket.socket() as sock:
        try:
            sock.bind((HOST, port))
        except OSError as exc:
            raise RuntimeError(f"Cannot bind {HOST}:{port}: {exc}") from exc
        return sock.getsockname()[1]


def _wait_ready(process: subprocess.Popen, port: int, expected: dict[str, str], timeout: float = 30) -> None:
    deadline = time.monotonic() + timeout
    last_error = None
    while time.monotonic() < deadline:
        if process.poll() is not None:
            raise RuntimeError(f"Vite exited during startup (code {process.returncode})")
        connection = HTTPConnection(HOST, port, timeout=1)
        try:
            connection.request("GET", "/__tcg_ready")
            response = connection.getresponse()
            if response.status != 200:
                raise RuntimeError(f"Vite readiness returned HTTP {response.status}")
            if json.loads(response.read(1024)) != expected:
                raise RuntimeError("Vite readiness returned the wrong server identity or feature flags")
            return
        except (OSError, HTTPException) as exc:
            last_error = exc
            time.sleep(0.1)
        except ValueError as exc:
            raise RuntimeError("Invalid Vite readiness response") from exc
        finally:
            connection.close()
    raise RuntimeError(f"Vite did not become ready at {HOST}:{port} within {timeout}s") from last_error


@contextmanager
def vite(frontend: Path, env: dict[str, str], log: Path, port: int = 0):
    if env.get("TCG_OFFLINE") != "1":
        raise RuntimeError("Managed Vite requires TCG_OFFLINE=1")
    for flag in ("E2E_PROJECT_WORKSPACES_V2", "E2E_APPROVAL_CONTINUATION_ENABLED"):
        if env.get(flag) not in ("true", "false"):
            raise RuntimeError(f"Managed Vite requires {flag} to be true or false")
    port = _available_port(port)
    expected = {
        "nonce": secrets.token_hex(16),
        "workspaces": env["E2E_PROJECT_WORKSPACES_V2"],
        "continuation": env["E2E_APPROVAL_CONTINUATION_ENABLED"],
    }
    # --strictPort handles a competing bind after our check. A response alone
    # cannot prove this process owns the port, so also check the per-run nonce.
    command = ["node", "node_modules/vite/bin/vite.js", "--host", HOST, "--port", str(port), "--strictPort"]
    with log.open("w") as output:
        process = subprocess.Popen(
            command,
            cwd=frontend,
            env={**env, "TCG_VITE_NONCE": expected["nonce"]},
            stdin=subprocess.DEVNULL,
            stdout=output,
            stderr=subprocess.STDOUT,
            start_new_session=True,
        )
        try:
            _wait_ready(process, port, expected)
            yield f"http://{HOST}:{port}"
            if process.poll() is not None:
                raise RuntimeError(f"Vite exited during browser checks (code {process.returncode})")
        finally:
            stop(process)
