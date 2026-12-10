"""Subprocess checks for setup failures and project-independent uv invocation."""
import importlib.util
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
EXAMPLES = ROOT / "examples"


class InvocationTests(unittest.TestCase):
    def assert_setup_failure(self, result, output, reason):
        self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
        self.assertIn("Browser check failed", result.stdout)
        self.assertIn("Chromium installation", result.stdout)
        self.assertNotIn("Traceback", result.stderr)
        error = json.loads((output / "error.json").read_text())["error"]
        self.assertIn(reason, error)
        self.assertEqual(json.loads((output / "diagnostics.json").read_text()), [])
        self.assertEqual({path.name for path in output.iterdir()}, {"error.json", "diagnostics.json"})

    def test_missing_playwright_reports_setup_failure(self):
        env = {**os.environ, "PYTHONPATH": "", "PYTHONDONTWRITEBYTECODE": "1"}
        with tempfile.TemporaryDirectory() as work:
            work = Path(work)
            for name in ("element_discovery.py", "console_logging.py", "spa_verification.py"):
                with self.subTest(name=name):
                    output = work / name
                    extra = ["--button-name", "Save", "--expected-text", "Saved"] if name == "spa_verification.py" else []
                    result = subprocess.run([
                        sys.executable, "-S", str(EXAMPLES / name), "--url", "http://127.0.0.1:9/",
                        "--ready-selector", "body", "--output-dir", str(output), *extra,
                    ], cwd=work, env=env, capture_output=True, text=True, timeout=15)
                    self.assert_setup_failure(result, output, "No module named 'playwright'")

    @unittest.skipUnless(shutil.which("uv") and importlib.util.find_spec("playwright"),
                         "Requires uv and its cached Playwright requirements; run the documented uv command")
    def test_uv_from_nested_project_with_missing_browser(self):
        with tempfile.TemporaryDirectory(prefix="webapp-testing-uv-") as work:
            work = Path(work)
            project = work / "unrelated-project"
            nested = project / "src" / "nested"
            nested.mkdir(parents=True)
            (project / "pyproject.toml").write_text(
                '[project]\nname = "unrelated"\nversion = "0.0.0"\nrequires-python = "==0.1"\n'
            )
            (project / "uv.toml").write_text("This deliberately invalid TOML must not be loaded.\n")
            (project / "uv.lock").write_text("Unrelated lockfile must not be touched.\n")
            before = {path.relative_to(project): path.read_bytes() for path in project.rglob("*") if path.is_file()}
            browsers = work / "empty-browser-cache"
            browsers.mkdir()
            output = work / "artifacts"
            env = {**os.environ, "PLAYWRIGHT_BROWSERS_PATH": str(browsers), "PYTHONDONTWRITEBYTECODE": "1"}
            result = subprocess.run([
                shutil.which("uv"), "run", "--offline", "--isolated", "--no-project", "--no-config",
                "--with-requirements", str(ROOT / "requirements.txt"),
                "python", "-B", str(EXAMPLES / "element_discovery.py"), "--url", "http://127.0.0.1:9/",
                "--ready-selector", "body", "--timeout-ms", "1000", "--output-dir", str(output),
            ], cwd=nested, env=env, capture_output=True, text=True, timeout=60)
            self.assert_setup_failure(result, output, "Executable doesn't exist")
            self.assertIn("playwright install", json.loads((output / "error.json").read_text())["error"])
            self.assertEqual(list(browsers.iterdir()), [], "Example installed a browser implicitly")
            after = {path.relative_to(project): path.read_bytes() for path in project.rglob("*") if path.is_file()}
            self.assertEqual(before, after, "Invocation modified the caller's project")
            self.assertFalse(any(path.name == ".venv" for path in project.rglob("*")))


if __name__ == "__main__":
    unittest.main()
