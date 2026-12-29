from contextlib import redirect_stdout
from io import StringIO
import os
from pathlib import Path
import shlex
import subprocess
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from verification import diagnostics


class DiagnosticTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(TemporaryDirectory()))
        self.git("init", "-q", "-b", "main")
        self.write("docs/guide.md")
        self.git("add", ".")
        self.git("commit", "-qm", "base")
        self.git("switch", "-qc", "feature")

    def git(self, *args):
        command = ["git", "-c", "user.name=Test", "-c", "user.email=test@example.test", "-c", "core.hooksPath=/dev/null", *args]
        env = {"PATH": os.environ["PATH"], "HOME": str(self.root), "GIT_CONFIG_NOSYSTEM": "1", "TMPDIR": str(self.root)}
        return subprocess.check_output(command, cwd=self.root, text=True, env=env)

    def write(self, path, text="fixture"):
        file = self.root / path
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_text(text)

    def test_plan_includes_all_change_sources_and_both_sides_of_rename(self):
        self.git("mv", "docs/guide.md", "README.md")
        self.git("commit", "-qm", "rename")
        self.write("backend/app/contracts/example.py")
        self.git("add", ".")
        self.write("README.md", "changed")
        spec = "e2e/unsafe $(echo hello).spec.js"
        self.write(f"frontend/{spec}")
        self.write("frontend/e2e/approval-continuation.spec.js")
        before = self.git("status", "--porcelain")
        state = diagnostics.git_state(self.root, "main")
        self.assertEqual((state["branch"], state["ahead"], state["behind"], state["dirty"]), ("feature", 1, 0, True))
        with redirect_stdout(StringIO()) as output:
            self.assertEqual(diagnostics.plan(self.root, "main"), 0)
        for item in (
            "committed 2",
            "staged 1",
            "unstaged 1",
            "untracked 2",
            "Documentation",
            "API contracts",
            "ci backend",
            "ci frontend",
            "--profile continuation",
        ):
            self.assertIn(item, output.getvalue())
        self.assertIn(shlex.quote(spec), output.getvalue())
        self.assertEqual(before, self.git("status", "--porcelain"))

    def test_clean_checkout_and_missing_base(self):
        with redirect_stdout(StringIO()) as output:
            self.assertEqual(diagnostics.plan(self.root, "main"), 0)
            self.assertEqual(diagnostics.plan(self.root, "--help"), 2)
        self.assertIn("No local changes", output.getvalue())
        self.assertIn("unavailable", output.getvalue())
        self.assertFalse(diagnostics.git_state(self.root)["dirty"])

    def test_plan_includes_image_for_runtime_and_packaging_changes(self):
        for path in (
            "backend/Dockerfile",
            ".dockerignore",
            "schemas/spec.schema.json",
            "backend/execution_runtime/package-lock.json",
            "backend/tests/packaged_runtime.py",
        ):
            with self.subTest(path=path), redirect_stdout(StringIO()) as output:
                diagnostics._recommend(self.root, {path})
                self.assertIn("scripts/verify.py image", output.getvalue())
        with redirect_stdout(StringIO()) as output:
            diagnostics._recommend(self.root, {"frontend/package.json"})
            self.assertNotIn("scripts/verify.py image", output.getvalue())

    def test_plan_ignores_changes_unique_to_the_base(self):
        self.git("switch", "-q", "main")
        self.write("backend/app/main.py")
        self.git("add", ".")
        self.git("commit", "-qm", "upstream")
        self.git("switch", "-q", "feature")
        self.write("docs/guide.md", "local")
        with redirect_stdout(StringIO()) as output:
            self.assertEqual(diagnostics.plan(self.root, "main"), 0)
        self.assertIn("Documentation", output.getvalue())
        self.assertNotIn("ci backend", output.getvalue())
        self.assertEqual(diagnostics.git_state(self.root, "main")["behind"], 1)

    def test_doctor_handles_missing_packages_and_tools_without_printing_environment(self):
        self.write("backend/requirements.txt", "does-not-exist-for-verification>=1")
        self.write("backend/requirements-dev.txt", "# empty")
        with patch.dict(os.environ, {"PATH": "", "JWT_SECRET_KEY": "secret-marker"}), redirect_stdout(StringIO()) as output:
            self.assertEqual(diagnostics.doctor(self.root, "main"), 1)
        self.assertNotIn("secret-marker", output.getvalue())
        for item in (
            "does-not-exist-for-verification",
            "unavailable",
            "npm ci in frontend",
            "npm ci in backend/execution_runtime",
            "playwright install chromium",
        ):
            self.assertIn(item, output.getvalue())
