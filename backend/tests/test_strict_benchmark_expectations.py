"""Exercise the strict offline CLI contract with one good fixture and one under test."""

from contextlib import redirect_stderr, redirect_stdout
from io import StringIO
import json
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

REPO_ROOT = Path(__file__).resolve().parents[2]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from scripts import evaluate_orchestrator, evaluate_requirements

FIXTURES = {
    evaluate_requirements: ({"document_text": "The system shall export saved reports as CSV."}, {"maximum_duplicate_requirements": 0}),
    evaluate_orchestrator: ({"include_baseline_suite": False}, {"expected_has_baseline_test_suite": False, "expected_changed_item_count": 0}),
}


class StrictBenchmarkTests(unittest.TestCase):
    def _evaluate(self, evaluator, expectation, *, strict=True):
        fixture, valid = FIXTURES[evaluator]
        with TemporaryDirectory() as directory:
            inputs = Path(directory) / "inputs"
            expectations = Path(directory) / "expectations"
            report = Path(directory) / "report.json"
            inputs.mkdir()
            expectations.mkdir()
            for name in ("control", "subject"):
                (inputs / f"{name}.json").write_text(json.dumps({"name": name, **fixture}))
            (expectations / "control.json").write_text(json.dumps(valid))
            if expectation is not None:
                content = expectation if isinstance(expectation, str) else json.dumps(expectation)
                (expectations / "subject.json").write_text(content)

            argv = [evaluator.__name__, "--offline", "--input-dir", str(inputs), "--expectation-dir", str(expectations), "--output-json", str(report)]
            if strict:
                argv.append("--strict")
            with patch.object(sys, "argv", argv), redirect_stdout(StringIO()) as stdout, redirect_stderr(StringIO()) as stderr:
                code = evaluator.main()
            return code, stdout.getvalue(), stderr.getvalue(), json.loads(report.read_text()) if report.exists() else None

    def _assert_invalid(self, evaluator, expectation, reason):
        code, stdout, stderr, _ = self._evaluate(evaluator, expectation)
        self.assertEqual(code, 2, (stdout, stderr))
        self.assertIn("subject.json", stderr)
        self.assertRegex(stderr.lower(), reason)
        self.assertNotIn("[PASS] subject", stdout)

    def test_one_invalid_expectation_fails_the_entire_suite(self):
        for evaluator, (_, valid) in FIXTURES.items():
            for expectation, reason in (
                (None, "missing|not found|does not exist|no such file|required"),
                ("{", "invalid|malformed|decode|expecting"),
                ('{"name": "one", "name": "two"}', "duplicate"),
                ([], "object|dict"),
                ({}, "check|assertion"),
                ({"description": "Metadata only"}, "check|assertion"),
                ({"typo_key": True}, "typo_key"),
                ({**valid, "typo_key": True}, "typo_key"),
            ):
                with self.subTest(evaluator=evaluator.__name__, expectation=expectation):
                    self._assert_invalid(evaluator, expectation, reason)

    def test_disabled_checks_and_malformed_values_cannot_pass(self):
        for evaluator, expectation, reason in (
            (evaluate_requirements, {"require_sequential_ids": False}, "check|assertion"),
            (evaluate_requirements, {"minimum_requirements": True}, "minimum_requirements"),
            (evaluate_requirements, {"minimum_concept_coverage_ratio": 1.0}, "concept"),
            (evaluate_requirements, {"must_include_concepts": [{"keywords": [" "]}]}, "keywords"),
            (evaluate_requirements, {"must_include_concepts": [{"keywords": ["\u001c"]}], "minimum_concept_coverage_ratio": 1}, "keywords"),
            (evaluate_requirements, {"must_include_concepts": [{"keywords": ["export"], "matc": "across_set"}]}, "matc"),
            (evaluate_requirements, {"must_exclude_keywords": "abc"}, "must_exclude_keywords"),
            (evaluate_orchestrator, {"expected_blocker_codes": []}, "expected_blocker_codes|check|assertion"),
            (evaluate_orchestrator, {"require_enabled_primary": "false"}, "require_enabled_primary"),
            (evaluate_orchestrator, {"expected_changed_item_count": 0.5}, "expected_changed_item_count"),
        ):
            with self.subTest(evaluator=evaluator.__name__, expectation=expectation):
                self._assert_invalid(evaluator, expectation, reason)

    def test_false_and_zero_are_real_checks_and_unmet_checks_keep_their_report(self):
        for evaluator, unmet in (
            (evaluate_requirements, {"minimum_requirements": 99}),
            (evaluate_orchestrator, {"expected_has_baseline_test_suite": True}),
        ):
            with self.subTest(evaluator=evaluator.__name__):
                code, _, stderr, report = self._evaluate(evaluator, unmet)
                self.assertEqual(code, 1, stderr)
                self.assertFalse(report["overall"]["all_expectations_met"])
                results = {result["name"]: result["expectation_result"] for result in report["benchmarks"]}
                self.assertTrue(results["control"]["all_met"])
                self.assertEqual({check["name"]: check["expected"] for check in results["control"]["checks"]}, FIXTURES[evaluator][1])
                self.assertFalse(results["subject"]["all_met"])
                self.assertTrue(any(not check["met"] for check in results["subject"]["checks"]))

    def test_exploratory_run_can_omit_expectations(self):
        for evaluator in FIXTURES:
            with self.subTest(evaluator=evaluator.__name__):
                code, _, stderr, report = self._evaluate(evaluator, None, strict=False)
                self.assertEqual(code, 0, stderr)
                self.assertFalse(report["overall"]["strict_mode"])
                self.assertEqual({result["name"] for result in report["benchmarks"]}, {"control", "subject"})
