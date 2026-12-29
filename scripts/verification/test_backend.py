"""Run small synthetic suites through the same CLI as the backend gates."""

from contextlib import redirect_stderr, redirect_stdout
from io import StringIO
import json
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import run_backend_p1 as runner

MODULE = "test_verification_fixture"
PASS = f"{MODULE}.Cases.test_ok"
SKIP = f"{MODULE}.Cases.test_skip"


class BackendReportTests(unittest.TestCase):
    def setUp(self):
        root = Path(self.enterContext(TemporaryDirectory()))
        tests = root / "backend/tests"
        tests.mkdir(parents=True)
        self.source = tests / f"{MODULE}.py"
        self.selection = tests / "priority1.txt"
        self.report = root / "run/backend.json"
        self.enterContext(patch.object(runner, "ROOT", root))
        self.enterContext(patch.object(runner, "SELECTION", self.selection))
        self.enterContext(patch.object(sys, "path", [str(tests), *sys.path]))
        self.addCleanup(sys.modules.pop, MODULE, None)

    def invoke(self, *args):
        with patch.object(sys, "argv", ["run_backend_p1.py", *args]), redirect_stderr(StringIO()), redirect_stdout(StringIO()) as out:
            code = runner.main()
        return code, out.getvalue()

    def test_only_test_ids_are_reported_for_assertions_subtests_and_errors(self):
        self.source.write_text(
            """import unittest
class Cases(unittest.TestCase):
    def test_ok(self):
        pass
    def test_bad(self):
        with self.subTest(token="secret"):
            self.fail("private details")
    def test_error(self):
        raise RuntimeError("sensitive message")
class BrokenFixture(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        raise RuntimeError("private fixture data")
    def test_unreached(self):
        pass
"""
        )
        self.selection.write_text(PASS)
        self.assertEqual(self.invoke("--list"), (0, f"{PASS}\nTotal: 1 critical backend tests\n"))
        self.assertEqual(self.invoke("--report", str(self.report))[0], 0)
        self.assertEqual(json.loads(self.report.read_text()), {"passed": [PASS], "failed": [], "skipped": [], "flaky": []})
        self.assertEqual(self.invoke("--full", "--report", str(self.report))[0], 1)
        expected = [f"{MODULE}.BrokenFixture.setUpClass", f"{MODULE}.Cases.test_bad", f"{MODULE}.Cases.test_error"]
        self.assertEqual(json.loads(self.report.read_text()), {"passed": [PASS], "failed": expected, "skipped": [], "flaky": []})

    def test_skip_exception_is_limited_to_one_exact_case_in_full_discovery(self):
        self.source.write_text(
            """import unittest
class Cases(unittest.TestCase):
    def test_ok(self):
        pass
    def test_skip(self):
        self.skipTest("private reason")
"""
        )
        self.selection.write_text(f"{PASS}\n{SKIP}")
        self.assertEqual(self.invoke("--full", "--report", str(self.report))[0], 1)
        with patch.object(runner, "RUNTIME_PROOF", SKIP):
            self.assertEqual(self.invoke("--report", str(self.report))[0], 1)
            self.assertEqual(self.invoke("--full", "--report", str(self.report))[0], 0)
        self.assertEqual(json.loads(self.report.read_text()), {"passed": [PASS], "failed": [], "skipped": [SKIP], "flaky": []})

    def test_empty_discovery_fails(self):
        self.assertEqual(self.invoke("--full", "--report", str(self.report))[0], 1)
        self.assertEqual(json.loads(self.report.read_text()), {"passed": [], "failed": [], "skipped": [], "flaky": []})
