"""Regression checks for the verification CLI and its browser evidence."""

import argparse
from contextlib import redirect_stderr, redirect_stdout
from io import StringIO
import json
import os
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import verify
from verification.browser import outcomes, selection, settings
from verification.run import environment


class RunnerTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(TemporaryDirectory())).resolve()

    def test_installed_dotenv_respects_offline_environment_before_backend_imports(self):
        from dotenv import load_dotenv

        with patch.dict(os.environ, environment(self.root), clear=True):
            load_dotenv(stream=StringIO("TCG_SAMPLE_KEY=from-file"), override=True)
            self.assertNotIn("TCG_SAMPLE_KEY", os.environ, "Refresh python-dotenv from backend/requirements.txt before running offline tests")

    def test_profiles_isolate_credentials_and_pair_feature_flags(self):
        secrets = {
            "JWT_SECRET_KEY": "private-marker",
            "GEMINI_API_KEY": "private-marker",
            "MODEL_NAME": "gemini-private-override",
            "VITE_FIREBASE_API_KEY": "private-marker",
            "E2E_LIVE": "1",
            "PETF_EXECUTION_TARGET_CHROMIUM_TEST": "1",
            "NODE_OPTIONS": "private-marker",
        }
        with patch.dict(os.environ, secrets):
            for profile, flags in (("p1", ("false", "false")), ("workspace", ("true", "false")), ("continuation", ("true", "true"))):
                env = environment(self.root) | settings(profile)
                self.assertNotIn("private-marker", str(env))
                self.assertEqual(env["PYTHON_DOTENV_DISABLED"], "1")
                self.assertNotIn("MODEL_NAME", env)
                self.assertTrue(env["LANG"].endswith(".UTF-8"))
                self.assertEqual(env["E2E_LIVE"], "0")
                self.assertNotIn("PETF_EXECUTION_TARGET_CHROMIUM_TEST", env)
                for prefix in ("E2E", "VITE"):
                    self.assertEqual((env[f"{prefix}_PROJECT_WORKSPACES_V2"], env[f"{prefix}_APPROVAL_CONTINUATION_ENABLED"]), flags)

    def test_scoped_selection_uses_literal_paths_and_loopback(self):
        (self.root / "e2e").mkdir()
        path = self.root / "e2e/one[2].spec.js"
        path.touch()
        args = selection(self.root, "default", "e2e/one[2].spec.js")
        self.assertRegex(str(path), args[-1])
        self.assertNotRegex(str(path).replace("[2]", "2"), args[-1])
        for tag in ("live", "target", "workspace-only"):
            self.assertRegex(f"case @{tag}", args[args.index("--grep-invert") + 1])
        (self.root / "outside.spec.js").touch()
        with self.assertRaises(ValueError):
            selection(self.root, "default", "e2e/../outside.spec.js")
        self.assertEqual(verify.loopback_port("http://127.0.0.1:5180"), 5180)
        for url in ("https://example.com", "http://localhost:99999", "http://localhost:5173@other:80"):
            with self.assertRaises(argparse.ArgumentTypeError):
                verify.loopback_port(url)

    def test_reports_retry_and_unexpected_skips_without_raw_test_output(self):
        tests = [{"projectId": status, "status": status, "results": ["private-marker"]} for status in ("expected", "flaky", "skipped", "unexpected")]
        spec = {"title": "private-marker", "file": "reviewed-design-workspaces.spec.js", "tags": ["legacy-only"], "id": "case", "tests": tests}
        suites = [{"specs": [], "suites": [{"specs": [spec]}]}]
        counts, unexpected = outcomes(suites, "p1", False)
        self.assertEqual({key: len(ids) for key, ids in counts.items()}, {"passed": 1, "flaky": 1, "skipped": 1, "failed": 1})
        self.assertEqual(unexpected, counts["skipped"])
        self.assertNotIn("private-marker", str(counts))
        self.assertEqual(outcomes(suites, "workspace", False)[1], [])
        self.assertTrue(outcomes(suites, "workspace", True)[1])
        self.assertTrue(outcomes(suites, "default", False)[1])
        spec["tags"] = ["workspace-only"]
        self.assertEqual(outcomes(suites, "default", False)[1], [])
        self.assertTrue(outcomes(suites, "workspace", False)[1])

    def test_cli_propagates_child_exit_and_reports_cancellation(self):
        def fail(run, full):
            with run.step("synthetic failure"):
                run.command([sys.executable, "-c", "raise SystemExit(7)"])

        for action, expected in ((fail, 7), (KeyboardInterrupt, 130)):
            with (
                TemporaryDirectory(dir=self.root) as directory,
                patch.object(verify, "ROOT", Path(directory)),
                patch.object(verify, "backend", side_effect=action),
                patch.object(sys, "argv", ["verify.py", "ci", "backend"]),
                patch.object(verify.signal, "signal"),
                redirect_stdout(StringIO()),
                redirect_stderr(StringIO()),
            ):
                self.assertEqual(verify.main(), expected)
                report = next(Path(directory).glob("verification-results/*/summary.json"))
                self.assertEqual(json.loads(report.read_text())["exit_code"], expected)

    def test_image_cli_runs_only_the_new_image_without_host_inputs_and_propagates_failure(self):
        image_id = "sha256:" + "a" * 64
        commands = []

        def docker(args, cwd, env):
            self.assertEqual(cwd, self.root)
            self.assertEqual(env["DOCKER_CONTEXT"], "test-context")
            self.assertNotIn("GEMINI_API_KEY", env)
            commands.append(args)
            if args[:2] == ["docker", "build"]:
                Path(args[args.index("--iidfile") + 1]).write_text(image_id + "\n")
                return 0
            return 7

        with (
            patch.object(verify, "ROOT", self.root),
            patch.dict(os.environ, {"DOCKER_CONTEXT": "test-context", "GEMINI_API_KEY": "private-marker"}),
            patch.object(sys, "argv", ["verify.py", "image"]),
            patch.object(verify.signal, "signal"),
            patch("verification.run.execute", side_effect=docker),
            redirect_stdout(StringIO()),
            redirect_stderr(StringIO()),
        ):
            self.assertEqual(verify.main(), 7)
        build, run = commands
        platform = ["--platform", "linux/amd64"]
        self.assertEqual(build, ["docker", "build", *platform, "--load", "--file", "backend/Dockerfile", "--iidfile", build[-2], "."])
        self.assertFalse(Path(build[-2]).exists())
        flags = ["--rm", "--pull=never", *platform, "--network", "none", "--shm-size=1g"]
        self.assertEqual(run, ["docker", "run", *flags, image_id, "python", "backend/tests/packaged_runtime.py"])
        report = json.loads(next(self.root.glob("verification-results/*/summary.json")).read_text())
        self.assertEqual(report["profile"], "image")
        self.assertEqual([step["status"] for step in report["steps"]], ["passed", "failed"])
        self.assertEqual(report["steps"][0]["image_id"], image_id)
        self.assertNotIn("private-marker", str(report))
        self.assertNotIn("packaged runtime", str(report["excluded"]))
        self.assertIn("target-binding", str(report["excluded"]))

    def test_image_rejects_an_invalid_build_id_before_running(self):
        run = verify.Run(self.root, "image", self.root)
        (run.home / "image.id").write_text("latest")
        with patch.object(run, "command") as command, redirect_stdout(StringIO()):
            with self.assertRaisesRegex(RuntimeError, "valid image ID"):
                verify.image(run)
        command.assert_called_once()

    def test_a_gated_skip_requires_the_same_case_to_run_in_another_build(self):
        from verification.run import Run

        run = Run(self.root, "ci frontend", self.root)
        case = {"passed": ["one"], "skipped": ["two"], "flaky": []}
        other = {"passed": ["three"], "skipped": [], "flaky": []}
        with patch.object(run, "command"), patch.object(verify, "browser", side_effect=[case, other, other]), redirect_stdout(StringIO()):
            with self.assertRaisesRegex(RuntimeError, "two"):
                verify.frontend(run, False, 1)
        other["flaky"] = ["two"]
        with patch.object(run, "command"), patch.object(verify, "browser", side_effect=[case, other, other]), redirect_stdout(StringIO()):
            verify.frontend(run, False, 1)
