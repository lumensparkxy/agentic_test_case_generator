"""Journey audit verification, evidence validation and local history."""

from contextlib import redirect_stdout
from io import StringIO
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import journey_audit as audit


class JourneyAuditTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(TemporaryDirectory())).resolve()
        self.enterContext(redirect_stdout(StringIO()))
        self.summary = {
            "profile": "check frontend",
            "source": {"commit": "abc", "dirty": False},
            "steps": [{"name": "Playwright workspace", "status": "passed", "tests": {"passed": ["test1"], "failed": [], "flaky": [], "skipped": []}}],
            "exit_code": 0,
            "excluded": ["live services"],
        }
        self.item = {
            "id": "wrong-report",
            "title": "Wrong report",
            "journey": "Deliver",
            "priority": "P1",
            "steps": "Open report A",
            "expected": "A",
            "actual": "B",
            "impact": "Wrong case",
            "action": "Bind the report ID",
            "evidence": ["saved report.txt"],
        }

    def run_dir(self, number, items=(), resolved=()):
        run = self.root / f"20260101-0000{number:02}-example"
        run.mkdir()
        audit.prepare(run)
        (run / "saved report.txt").write_text("synthetic")
        path = run / "audit.json"
        notes = audit.read(path)
        notes["coverage"]["Deliver"] = "Opened synthetic saved reports in workspace"
        path.write_text(json.dumps(notes | {"findings": list(items), "resolved": list(resolved)}))
        audit.prepare(run)
        return run

    def render(self, run, record=True):
        audit.report(run, self.summary, record)
        return (run / "journeys.md").read_text()

    def test_preview_ranks_evidence_without_changing_memory(self):
        items = [self.item | {"priority": f"P{i}", "id": f"case-{i}", "title": f"Problem {i}"} for i in (3, 1, 2, 0)]
        run = self.run_dir(1, items)
        report = self.render(run, record=False)
        for i in range(3):
            self.assertLess(report.index(f"Problem {i}"), report.index(f"Problem {i + 1}"))
        self.assertIn("saved%20report.txt", report)
        self.assertIn("Scoped spec only", report)
        self.assertFalse((self.root / "journey-history").exists())
        self.assertEqual(self.render(run), report)
        with self.assertRaises(ValueError):
            self.render(run)

    def test_unobserved_reproduced_resolved_and_reopened_are_distinct(self):
        first = self.run_dir(1, [self.item])
        self.assertIn("New", self.render(first))
        second = self.run_dir(2)
        self.assertIn("awaiting retest", self.render(second))
        self.assertIn("Reproduced", self.render(self.run_dir(3, [self.item])))
        retest = {"id": self.item["id"], "retest": "A opened", "evidence": self.item["evidence"]}
        self.assertIn("A opened", self.render(self.run_dir(4, resolved=[retest])))
        self.assertNotIn("Wrong report", self.render(self.run_dir(5)))
        self.assertIn("Reopened", self.render(self.run_dir(6, [self.item])))
        latest = audit.history(self.run_dir(7))[self.item["id"]]
        self.assertEqual(latest["first_seen"], first.name)
        self.assertFalse(latest["resolved"])

    def test_resolution_does_not_appear_under_unrelated_pending_findings(self):
        first = self.run_dir(1, [self.item, self.item | {"id": "other", "title": "Earlier issue"}])
        self.render(first)
        retest = {"id": self.item["id"], "retest": "A opened", "evidence": self.item["evidence"]}
        pending, resolved = self.render(self.run_dir(2, resolved=[retest])).split("## Resolved by retest")
        self.assertIn(f"../{first.name}/journeys.md", pending)
        self.assertIn("Earlier issue", pending)
        self.assertNotIn("wrong-report", pending)
        self.assertIn("wrong-report", resolved)

    def test_rejects_incomplete_duplicate_and_outside_evidence(self):
        run = self.run_dir(1)
        (self.root / "outside").write_text("synthetic")
        (run / "link").symlink_to(self.root / "outside")
        (run / "empty").touch()
        base = audit.read(run / "audit.json")
        for invalid in (
            {"priority": "urgent"},
            {"steps": ""},
            {"journey": "unknown"},
            {"journey": "Inputs"},
            *({"evidence": e} for e in ([], ["missing"], ["empty"], ["../outside"], ["link"])),
        ):
            with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                audit.reconcile(run, base | {"findings": [self.item | invalid]}, {})
        with self.assertRaises(ValueError):
            audit.reconcile(run, base | {"findings": [self.item, self.item]}, {})
        with self.assertRaises(ValueError):
            audit.reconcile(run, base | {"resolved": [{"id": "unknown", "retest": "Okay", "evidence": self.item["evidence"]}]}, {})

    def test_feature_skips_and_repeats_are_counted_across_profiles(self):
        self.summary["profile"] = "full offline"
        self.summary["steps"] = [
            {"name": f"Playwright {profile}", "status": "passed", "tests": {"passed": passed, "skipped": skipped, "failed": [], "flaky": []}}
            for profile, passed, skipped in (("default", ["one"], ["two"]), ("workspace", ["two"], ["one"]), ("continuation", ["two"], []))
        ] + [{"name": "Browser profile coverage", "status": "passed"}]
        report = self.render(self.run_dir(1))
        self.assertNotIn("Incomplete verification", report)
        self.assertIn("All skipped cases ran successfully", report)
        self.assertIn("including retries — 2", report)

    def test_failed_or_partial_browser_checks_remain_separate(self):
        self.summary["profile"] = "full offline"
        self.summary["steps"][0]["tests"].update(failed=["failed-check"], skipped=["skip"], flaky=["retry"])
        report = self.render(self.run_dir(1))
        self.assertIn("Incomplete verification", report)
        self.assertIn("No results for continuation, default", report)
        self.assertIn("failed-check", report)
        self.assertIn("Skipped without a successful run in another profile — 1", report)
        self.assertIn("flaky `retry`", report)
        self.assertIn("No confirmed findings", report)
        self.assertEqual(audit.history(self.run_dir(2)), {})

    def test_probe_uses_managed_offline_workspace_and_surfaces_errors(self):
        run = self.run_dir(1)
        with patch.object(audit, "vite") as server, patch.object(audit, "execute", return_value=1) as execute:
            server.return_value.__enter__.return_value = "http://127.0.0.1:5180"
            with self.assertRaises(RuntimeError):
                audit.probe(self.root, run)
        command, output, env = execute.call_args.args
        self.assertTrue(command[1].endswith("/e2e/audit-intake.mjs"))
        self.assertEqual(output.parent, run)
        self.assertEqual(env["E2E_BASE_URL"], "http://127.0.0.1:5180")
        self.assertEqual(env["TCG_OFFLINE"], "1")
        self.assertEqual(env["VITE_PROJECT_WORKSPACES_V2"], "true")
        self.assertEqual(env["E2E_LIVE"], "0")
