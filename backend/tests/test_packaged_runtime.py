"""Exercise the packaged check with the real compiler and synthetic browser reports."""

import json
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from packaged_runtime import CASE, FINAL_STEP, check_run
from app.config import ExecutionSettings
from app.services.execution_service import preview_execution, run_execution


class PackagedRuntimeTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(TemporaryDirectory()))
        self.settings = ExecutionSettings(artifact_root=self.root)
        self.preview = preview_execution([CASE], settings=self.settings)
        self.case_id = self.preview.executable[0].id
        self.runner = self.enterContext(patch("app.services.execution_service.run_local_playwright_specs"))

    def execute(self):
        return run_execution([CASE], settings=self.settings, selected_test_case_ids=[self.case_id], verified_preview=self.preview)

    def test_missing_schema_stops_execution(self):
        read = Path.read_text
        for name in ("spec.schema.json", "ir.schema.json"):

            def omit_schema(path, *args, **kwargs):
                if path.name == name:
                    raise FileNotFoundError(name)
                return read(path, *args, **kwargs)

            with self.subTest(schema=name), patch.object(Path, "read_text", omit_schema), self.assertRaisesRegex(FileNotFoundError, name):
                self.execute()
            self.runner.assert_not_called()

    def check(self, attempts, *, faulty=False, errors=None, case_id=None, duplicate=False, code=None):
        test = {"annotations": [{"type": "caseId", "description": case_id or self.case_id}], "results": attempts}
        tests = [test, test] if duplicate else [test]
        report = {"suites": [{"specs": [{"tests": tests}]}], "errors": errors or []}
        (self.root / "results.json").write_text(json.dumps(report))
        self.runner.return_value = SimpleNamespace(
            paths=SimpleNamespace(artifacts_dir=self.root, html_report_dir=self.root),
            returncode=int(faulty) if code is None else code,
            stdout="",
            stderr="",
        )
        check_run(self.execute(), self.case_id, faulty=faulty)

    def test_requires_one_clean_attempt_for_the_selected_case(self):
        passed = {"status": "passed", "steps": [{"title": FINAL_STEP}]}
        self.check([passed])
        for attempts in ([], [{"status": "skipped"}], [passed, passed], [{"status": "passed", "steps": []}]):
            with self.subTest(attempts=attempts), self.assertRaises(RuntimeError):
                self.check(attempts)
        for changes in ({"duplicate": True}, {"case_id": "other"}, {"errors": [{"message": "runner crashed"}]}, {"code": 1}):
            with self.subTest(changes=changes), self.assertRaises(RuntimeError):
                self.check([passed], **changes)

    def test_only_the_seeded_assertion_with_diagnostics_counts_as_detection(self):
        error = {"message": "toBeVisible Order saved element(s) not found"}
        step = {"title": FINAL_STEP, "error": error}
        attachments = []
        for name in ("screenshot", "video", "trace"):
            path = self.root / name
            path.write_bytes(b"synthetic")
            attachments.append({"name": name, "path": str(path)})
        failed = {"status": "failed", "errors": [error], "steps": [step], "attachments": attachments}
        self.check([failed], faulty=True)
        for changes in (
            {"status": "timedOut"},
            {"steps": [dict(step, title="When I click Save")]},
            {"steps": [dict(step, error={"message": "toBeVisible: browser disconnected"})]},
            {"errors": [{"message": "browser disconnected"}]},
            {"errors": [error, {"message": "teardown failed"}]},
            {"attachments": attachments[:-1]},
        ):
            with self.subTest(changes=changes), self.assertRaises(RuntimeError):
                self.check([failed | changes], faulty=True)
