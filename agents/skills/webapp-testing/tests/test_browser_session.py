import argparse
from contextlib import contextmanager
from pathlib import Path
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import MagicMock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "examples"))
from browser_session import browser_session, cdp_endpoint, run


class SessionTests(unittest.TestCase):
    def test_endpoint_validation(self):
        for endpoint in ("http://127.0.0.1:9222", "https://localhost:9222", "ws://[::1]:9222/devtools/browser/a", "wss://localhost/a"):
            self.assertEqual(cdp_endpoint(endpoint), endpoint)
        for endpoint in ("http://example.com:9222", "file:///tmp/cdp", "localhost:9222", "http://localhost.evil:9222",
                         "http://user:pass@localhost:9222", "http://127.0.0.1:0", "http://localhost:99999",
                         "http://localhost:nope", "http://[::1", "http://localhost/#fragment"):
            with self.subTest(endpoint=endpoint), self.assertRaises(argparse.ArgumentTypeError):
                cdp_endpoint(endpoint)

    def exercise(self, attached, fail=False):
        page = MagicMock()
        context = MagicMock()
        context.new_page.return_value = page
        browser = MagicMock()
        browser.new_context.return_value = context
        browser.contexts = [context]
        chromium = MagicMock()
        chromium.launch.return_value = browser
        chromium.connect_over_cdp.return_value = browser
        playwright = SimpleNamespace(chromium=chromium)
        stopped = []

        @contextmanager
        def start():
            try:
                yield playwright
            finally:
                stopped.append(True)

        args = SimpleNamespace(cdp_url="http://127.0.0.1:9222" if attached else None,
                               timeout_ms=1000, width=1280, height=800)
        fake = SimpleNamespace(sync_playwright=start)
        with patch.dict(sys.modules, {"playwright.sync_api": fake}):
            try:
                with browser_session(args) as (actual_page, actual_context, owned):
                    self.assertIs(actual_page, page)
                    self.assertIs(actual_context, context)
                    self.assertEqual(owned, not attached)
                    if fail:
                        raise RuntimeError("assertion failed")
            except RuntimeError:
                self.assertTrue(fail)
        page.close.assert_called_once()
        page.set_default_timeout.assert_called_once_with(1000)
        page.set_default_navigation_timeout.assert_called_once_with(1000)
        context.set_default_timeout.assert_not_called()
        context.clear_cookies.assert_not_called()
        context.tracing.start.assert_not_called()
        self.assertEqual(stopped, [True])
        if attached:
            chromium.launch.assert_not_called()
            browser.new_context.assert_not_called()
            context.close.assert_not_called()
            browser.close.assert_not_called()
        else:
            chromium.launch.assert_called_once_with(headless=True, timeout=1000)
            context.close.assert_called_once()
            browser.close.assert_called_once()

    def test_owned_and_attached_success_and_failure(self):
        for attached in (False, True):
            for fail in (False, True):
                with self.subTest(attached=attached, fail=fail):
                    self.exercise(attached, fail)

    def test_partial_launch_failure_closes_owned_browser(self):
        browser = MagicMock()
        browser.new_context.side_effect = RuntimeError("no context")
        chromium = MagicMock()
        chromium.launch.return_value = browser

        @contextmanager
        def start():
            yield SimpleNamespace(chromium=chromium)

        with patch.dict(sys.modules, {"playwright.sync_api": SimpleNamespace(sync_playwright=start)}):
            with self.assertRaisesRegex(RuntimeError, "no context"):
                with browser_session(SimpleNamespace(cdp_url=None, timeout_ms=1000)):
                    self.fail("Should not yield")
        browser.close.assert_called_once()

    def test_navigation_failure_artifacts_and_trace_ownership(self):
        import json

        for attached in (False, True):
            with self.subTest(attached=attached), tempfile.TemporaryDirectory() as output:
                page, context = MagicMock(), MagicMock()
                page.goto.side_effect = RuntimeError("navigation failed")
                events = []

                @contextmanager
                def session(_args):
                    try:
                        yield page, context, not attached
                    finally:
                        events.append("released")

                args = SimpleNamespace(output_dir=output, url="http://127.0.0.1/",
                                       ready_selector="body", cdp_url="http://localhost:9222" if attached else None,
                                       timeout_ms=1000, width=1280, height=800)
                with patch("browser_session.browser_session", session):
                    self.assertEqual(run(args, MagicMock(), trace=True), 1)
                self.assertEqual(events, ["released"])
                page.on.assert_any_call("console", unittest.mock.ANY)
                self.assertEqual(page.on.call_count, 4)
                self.assertEqual(json.loads((Path(output) / "error.json").read_text())["error"], "navigation failed")
                self.assertTrue((Path(output) / "diagnostics.json").exists())
                page.screenshot.assert_called_once()
                if attached:
                    context.tracing.start.assert_not_called()
                    context.tracing.stop.assert_not_called()
                else:
                    context.tracing.start.assert_called_once()
                    context.tracing.stop.assert_called_once_with(path=str(Path(output) / "trace.zip"))

    def test_help_without_playwright_import(self):
        import subprocess
        examples = Path(__file__).resolve().parents[1] / "examples"
        for name in ("console_logging.py", "element_discovery.py", "spa_verification.py"):
            result = subprocess.run([sys.executable, "-S", str(examples / name), "--help"], capture_output=True, text=True)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertIn("--cdp-url", result.stdout)


if __name__ == "__main__":
    unittest.main()
