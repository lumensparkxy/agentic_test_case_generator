"""Run the explicit critical backend regression gate or broader unittest discovery."""

import argparse
import json
from pathlib import Path
import re
import sys
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT / "backend"), str(ROOT / "backend/tests"), str(ROOT)]
SELECTION = ROOT / "backend/tests/priority1.txt"
RUNTIME_PROOF = "test_execution_target_runtime.ExecutionTargetChromiumTests.test_selected_origin_and_escape_evidence"


def selected_suite(names):
    if not names or len(set(names)) != len(names):
        raise ValueError("P1 selection must contain unique explicit test methods")
    loader = unittest.TestLoader()
    suite = unittest.TestSuite()
    for name in names:
        if len(name.split(".")) != 3 or not name.split(".")[-1].startswith("test_"):
            raise ValueError(f"Select an explicit module.class.test_method: {name}")
        test = loader.loadTestsFromName(name)
        if loader.errors or test.countTestCases() != 1:
            raise ValueError(f"P1 test is missing or does not select exactly one method: {name}\n" + "\n".join(loader.errors))
        suite.addTest(test)
    return suite


def load_suite(full):
    if full:
        return unittest.TestLoader().discover(str(ROOT / "backend/tests"), pattern="test_*.py")
    names = [line.strip() for line in SELECTION.read_text().splitlines() if line.strip() and not line.startswith("#")]
    return selected_suite(names)


def case_id(test):
    # Subtest IDs contain parameter values. Fixture errors use e.g. "setUpClass (module.Class)".
    name = test.id()
    if match := re.fullmatch(r"(\w+) \(([\w.]+)\)", name):
        return f"{match[2]}.{match[1]}"
    method = name.partition(" ")[0]
    return method if re.fullmatch(r"[\w.]+", method) else "unittest.unknown"


def case_ids(suite):
    for item in suite:
        if isinstance(item, unittest.TestSuite):
            yield from case_ids(item)
        else:
            yield case_id(item)


class ReportingResult(unittest.TextTestResult):
    def startTestRun(self):
        super().startTestRun()
        self.passed = set()

    def addSuccess(self, test):
        super().addSuccess(test)
        self.passed.add(case_id(test))

    def outcomes(self):
        failed = {case_id(test) for test, _ in self.errors + self.failures}
        failed.update(case_id(test) for test in self.unexpectedSuccesses)
        skipped = {case_id(test) for test, _ in self.skipped + self.expectedFailures} - failed
        return {"passed": sorted(self.passed - skipped - failed), "failed": sorted(failed), "skipped": sorted(skipped), "flaky": []}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--full", action="store_true", help="Discover all backend tests instead of the critical selection")
    output = parser.add_mutually_exclusive_group()
    output.add_argument("--list", action="store_true", help="Validate and list the selected test methods without running them")
    output.add_argument("--report", type=Path, help="Write JSON test outcomes and fail on empty runs or unexpected skips")
    args = parser.parse_args()
    try:
        suite = load_suite(args.full)
    except ValueError as error:
        parser.error(str(error))
    if args.list:
        print("\n".join(case_ids(suite)))
        print(f"Total: {suite.countTestCases()} {'discovered' if args.full else 'critical'} backend tests")
        return 0
    result = unittest.TextTestRunner(verbosity=2, resultclass=ReportingResult).run(suite)
    if args.report:
        outcomes = result.outcomes()
        args.report.parent.mkdir(parents=True, exist_ok=True)
        args.report.write_text(json.dumps(outcomes, indent=2) + "\n", encoding="utf-8")
        unexpected = set(outcomes["skipped"]) - ({RUNTIME_PROOF} if args.full else set())
        if unexpected:
            print(f"Unexpected backend skips: {', '.join(sorted(unexpected))}", file=sys.stderr)
            return 1
        if not outcomes["passed"] and not outcomes["failed"]:
            print("No backend tests ran.", file=sys.stderr)
            return 1
    return 0 if result.wasSuccessful() else 1


if __name__ == "__main__":
    raise SystemExit(main())
