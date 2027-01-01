"""Run explicitly in the packaged backend, outside host unittest discovery."""

from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import sys
from threading import Thread

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.config import get_execution_settings
from app.contracts.execution import ExecutionRunResponse, ExecutionRunSummary
from app.contracts.test_cases import TestCase, TestStep
from app.services.execution_service import _annotation_description, _iter_playwright_tests, preview_execution, run_execution

CASE = TestCase(
    id="image-smoke",
    title="Save an order",
    automation_status="Automated",
    steps=[
        TestStep(step=1, action='Open "/order"', expected='exact heading "Order" is visible'),
        TestStep(step=2, action='Click exact button "Save"', expected='exact heading "Order saved" is visible'),
    ],
)
FINAL_STEP = 'And exact heading "Order saved" should be visible'


def check_run(run: ExecutionRunResponse, candidate_id: str, *, faulty: bool) -> None:
    expected = "failed" if faulty else "passed"
    if run.issues or run.status != expected or run.summary != ExecutionRunSummary(**{expected: 1}) or len(run.results) != 1:
        details = [(item.status, item.issues, item.stderr[-1500:]) for item in run.results]
        raise RuntimeError(f"Expected one {expected} case, got {run.summary}, runner issues {run.issues}, results {details}")
    item = run.results[0]
    if item.id != candidate_id or item.status != expected or item.returncode != (1 if faulty else 0) or not item.report_json_path:
        raise RuntimeError(f"Unexpected result for {item.id} ({item.status}, exit {item.returncode}, report {item.report_json_path})")

    # A summary can collapse retries or duplicate tests. Inspect the actual browser attempt.
    report = json.loads(Path(item.report_json_path).read_text())
    tests = list(_iter_playwright_tests(report))
    if report.get("errors") or len(tests) != 1 or _annotation_description(tests[0], "caseId") != candidate_id:
        raise RuntimeError("Expected only the selected generated case and no Playwright runner errors")
    attempts = tests[0].get("results", [])
    if len(attempts) != 1 or attempts[0]["status"] != expected:
        raise RuntimeError(f"Expected one {expected} Playwright attempt")

    attempt = attempts[0]
    steps = attempt.get("steps", [])
    if not steps or steps[-1]["title"] != FINAL_STEP:
        raise RuntimeError("The generated case did not reach the confirmation check")
    failures = [step for step in steps if step.get("error")]
    if not faulty:
        if failures or item.issues or attempt.get("errors"):
            raise RuntimeError("Healthy run contained errors")
        return
    message = steps[-1].get("error", {}).get("message", "")
    if len(failures) != 1 or not all(part in message for part in ("toBeVisible", "Order saved", "element(s) not found")):
        raise RuntimeError(f"Expected only the missing confirmation heading, got {item.issues}")
    # The attempt error includes the step message followed by a source excerpt.
    if len(item.issues) != 1 or item.issues[0].code != "playwright.error" or not item.issues[0].message.startswith(message):
        raise RuntimeError(f"Browser errors do not match the expected assertion: {item.issues}")
    evidence = {a["name"] for a in attempt.get("attachments", []) if a.get("path") and Path(a["path"]).stat().st_size}
    if missing := {"screenshot", "trace", "video"} - evidence:
        raise RuntimeError(f"Missing failure diagnostics: {sorted(missing)}")


def main() -> None:
    if os.geteuid() == 0:
        raise RuntimeError("Run the image with its configured non-root user")
    settings = get_execution_settings()
    requests = set()

    class OrderPage(BaseHTTPRequestHandler):
        def log_message(self, *_args):
            pass

        def do_GET(self):
            if self.path == "/order":
                body = """<h1>Order</h1><button onclick="location.href='/result'">Save</button>"""
            elif self.path == "/result":
                body = f"<h1>{heading}</h1>"
            else:
                self.send_error(404)
                return
            requests.add(self.path)
            self.send_response(200)
            self.send_header("Content-Type", "text/html")
            self.end_headers()
            self.wfile.write(body.encode())

    with ThreadingHTTPServer(("127.0.0.1", 0), OrderPage) as server:
        target = f"http://127.0.0.1:{server.server_port}"
        preview = preview_execution([CASE], target_base_url=target, settings=settings)
        if len(preview.executable) != 1:
            raise RuntimeError(f"Expected one executable case, got {preview.summary}")
        candidate_id = preview.executable[0].id
        thread = Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            for faulty, heading in ((False, "Order saved"), (True, "Order rejected")):
                requests.clear()
                run = run_execution([CASE], selected_test_case_ids=[candidate_id], target_base_url=target, settings=settings, verified_preview=preview)
                check_run(run, candidate_id, faulty=faulty)
                if requests != {"/order", "/result"}:
                    raise RuntimeError(f"Incomplete browser navigation: {requests}")
                outcome = f"detected the missing confirmation at '{FINAL_STEP}'" if faulty else "passed on the healthy page"
                print(f"{candidate_id} {outcome}")
        finally:
            server.shutdown()
            thread.join()


if __name__ == "__main__":
    main()
