#!/usr/bin/env python3
"""Real Chromium checks; skipped only if the Python package is unavailable."""
import importlib.util
import json
import os
from pathlib import Path
import shlex
import signal
import socket
import subprocess
import sys
import tempfile
import time
import unittest
from urllib.parse import urljoin

ROOT = Path(__file__).resolve().parents[1]
EXAMPLES = ROOT / "examples"


def check(condition, message):
    if not condition:
        raise AssertionError(message)


def invoke(name, base, output, endpoint=None, bad=False, mobile=False):
    command = [
        sys.executable, str(EXAMPLES / name), "--url", base,
        "--ready-selector", '[data-testid="app-ready"]',
        "--timeout-ms", "3000", "--output-dir", str(output),
    ]
    if name == "spa_verification.py":
        command += ["--button-name", "Save", "--expected-text", "Never appears" if bad else "Saved"]
    if endpoint:
        command += ["--cdp-url", endpoint]
    if mobile:
        command += ["--width", "390", "--height", "844"]
    result = subprocess.run(command, capture_output=True, text=True, timeout=40)
    check(result.returncode == (1 if bad else 0), f"{command!r}\n{result.stdout}\n{result.stderr}")
    check((output / "diagnostics.json").is_file(), "Missing diagnostics")
    check((output / ("failure.png" if bad else "screenshot.png")).is_file(), "Missing screenshot")
    if bad:
        check((output / "error.json").is_file(), "Missing error evidence")
        check((output / "trace.zip").exists() == (endpoint is None), "Trace ownership violated")
    if name == "element_discovery.py" and not bad:
        elements = json.loads((output / "elements.json").read_text())
        check(any(element["text"] == "Save" for element in elements), "Delayed button not discovered")
        for test_id, tag, text in (
            ("chart", "svg", ("Rendered SVG label" + "L" * 240)[:200]),
            ("chart-label", "text", "Rendered SVG label"),
            ("chart-long-label", "text", "L" * 200),
        ):
            check(any(
                element["test_id"] == test_id and element["tag"] == tag and element["text"] == text
                for element in elements
            ), f"Visible SVG match {test_id} not discovered or unbounded: {elements!r}")
        if endpoint:
            check(any(element["text"] == "Session available" for element in elements), "Existing session unavailable in temporary tab")
    if name == "console_logging.py":
        events = json.loads((output / "diagnostics.json").read_text())
        check({"console", "pageerror", "requestfailed", "http_error"} <= {event["type"] for event in events},
              f"Missing diagnostics classes: {events!r}")


def exercise(base):
    try:
        from playwright.sync_api import expect, sync_playwright
    except ImportError:
        print("BLOCKED: install requirements with uv, then explicitly install Chromium (see SKILL.md).", file=sys.stderr)
        return 2

    output = Path(tempfile.mkdtemp(prefix="webapp-testing-smoke-"))
    print(f"Smoke artifacts: {output}", flush=True)
    external = None
    try:
        for name in ("element_discovery.py", "console_logging.py", "spa_verification.py"):
            invoke(name, base, output / f"owned-{name}")
        invoke("spa_verification.py", base, output / "owned-mobile", mobile=True)
        invoke("spa_verification.py", base, output / "owned-failure", bad=True)
        invoke("spa_verification.py", "http://127.0.0.1:0/", output / "owned-navigation-failure", bad=True)
        check("Page.goto" in json.loads((output / "owned-navigation-failure" / "error.json").read_text())["error"],
              "Navigation failure not captured")

        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            port = sock.getsockname()[1]
        endpoint = f"http://127.0.0.1:{port}"
        with sync_playwright() as playwright:
            # This harness owns the external test browser; the example scripts must not close it.
            owned = playwright.chromium.launch(headless=True)
            try:
                probe = owned.new_page()
                probe.goto(base, wait_until="domcontentloaded")
                probe.get_by_role("link", name="Next").click()
                expect(probe).to_have_url(urljoin(base, "/next"))
                expect(probe.locator("#status")).to_have_text("Next page")
                probe.reload(wait_until="domcontentloaded")
                expect(probe.locator("#status")).to_have_text("Next page")
                probe.go_back(wait_until="domcontentloaded")
                expect(probe).to_have_url(base)
                expect(probe.locator("#status")).to_have_text("")
                probe.go_forward(wait_until="domcontentloaded")
                expect(probe).to_have_url(urljoin(base, "/next"))
                expect(probe.locator("#status")).to_have_text("Next page")
                probe.goto(urljoin(base, "/next"), wait_until="domcontentloaded")
                expect(probe.locator("#status")).to_have_text("Next page")
            finally:
                owned.close()
            external = subprocess.Popen([
                playwright.chromium.executable_path, "--headless",
                "--remote-debugging-address=127.0.0.1", f"--remote-debugging-port={port}",
                f"--user-data-dir={output / 'cdp-profile'}", "about:blank",
            ], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)
            deadline = time.monotonic() + 15
            while True:
                try:
                    with socket.create_connection(("127.0.0.1", port), timeout=0.1):
                        break
                except OSError:
                    if external.poll() is not None or time.monotonic() >= deadline:
                        raise RuntimeError("External test Chromium did not start")
                    time.sleep(0.05)
            browser = playwright.chromium.connect_over_cdp(endpoint, timeout=3000)
            context = browser.contexts[0]
            page = context.pages[0]
            page.set_viewport_size({"width": 900, "height": 600})
            page.goto(base, wait_until="domcontentloaded")
            page.locator('[data-testid="app-ready"]').wait_for()
            page.evaluate("localStorage.setItem('sentinel', 'keep')")
            context.add_cookies([{"name": "sentinel", "value": "keep", "url": base}])
            pages_before = list(context.pages)
            context.tracing.start(screenshots=True, snapshots=True)
            for name, bad, url, label in [
                ("element_discovery.py", False, base, "success"),
                ("console_logging.py", False, base, "success"),
                ("spa_verification.py", False, base, "success"),
                ("spa_verification.py", True, base, "failure"),
                ("spa_verification.py", True, "http://127.0.0.1:0/", "navigation-failure"),
            ]:
                invoke(name, url, output / f"cdp-{name}-{label}", endpoint, bad)
                if label == "navigation-failure":
                    error = json.loads((output / f"cdp-{name}-{label}" / "error.json").read_text())["error"]
                    check("Page.goto" in error, "Attached navigation failure not captured")
                check(external.poll() is None and browser.is_connected(), "Attached example closed external browser")
                check(len(context.pages) == len(pages_before), "Attached example leaked/closed a page")
                check(not page.is_closed() and page.url == base, "Existing tab changed")
                check(page.viewport_size == {"width": 900, "height": 600}, "Existing page viewport changed")
                check(page.evaluate("localStorage.getItem('sentinel')") == "keep", "Storage cleared")
                check(any(cookie["name"] == "sentinel" and cookie["value"] == "keep" for cookie in context.cookies()), "Cookie cleared")
                check(page.locator("#status").inner_text() == "", "Existing page was interacted with")
            context.tracing.stop(path=str(output / "caller-trace.zip"))
            check((output / "caller-trace.zip").is_file(), "Attached example stopped the caller's tracing")
        # Invalid endpoints fail before an attachment is attempted.
        bad_endpoint = subprocess.run([
            sys.executable, str(EXAMPLES / "element_discovery.py"), "--url", base,
            "--ready-selector", "body", "--cdp-url", "http://example.com:9222",
        ], capture_output=True, text=True, timeout=10)
        check(bad_endpoint.returncode == 2 and "loopback" in bad_endpoint.stderr, "Remote CDP was accepted")
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            closed_port = sock.getsockname()[1]
        failed_connection = subprocess.run([
            sys.executable, str(EXAMPLES / "console_logging.py"), "--url", base,
            "--ready-selector", "body", "--timeout-ms", "1000",
            "--output-dir", str(output / "failed-connection"), "--cdp-url", f"http://127.0.0.1:{closed_port}",
        ], capture_output=True, text=True, timeout=10)
        check(failed_connection.returncode == 1 and "Browser check failed" in failed_connection.stdout, "Failed CDP connection not reported")
        print("PASS: owned/CDP discovery, diagnostics, interaction, failure evidence, external-state preservation")
        return 0
    except Exception as error:
        print(f"Browser smoke failed or blocked: {error}", file=sys.stderr)
        return 1
    finally:
        if external is not None:
            try:
                os.killpg(external.pid, signal.SIGTERM)
                external.wait(timeout=5)
            except ProcessLookupError:
                pass
            except subprocess.TimeoutExpired:
                os.killpg(external.pid, signal.SIGKILL)
                external.wait(timeout=5)


@unittest.skipUnless(importlib.util.find_spec("playwright"), "Playwright package unavailable; run the documented uv command")
class ExampleTests(unittest.TestCase):
    def test_examples_with_owned_fixture_and_external_cdp(self):
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            port = sock.getsockname()[1]
        server_command = shlex.join([sys.executable, str(ROOT / "tests" / "fixtures" / "spa_server.py"), "--port", str(port)])
        # An unrelated working directory catches accidental project-relative paths.
        with tempfile.TemporaryDirectory(prefix="webapp-testing-caller-") as caller:
            result = subprocess.run([
                sys.executable, str(ROOT / "scripts" / "with_server.py"),
                "--server", server_command, "--port", str(port), "--",
                sys.executable, str(Path(__file__).resolve()), "--exercise", f"http://127.0.0.1:{port}/app.html",
            ], cwd=caller, capture_output=True, text=True, timeout=180)
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
            self.assertFalse((Path(caller) / ".venv").exists())
        with socket.socket() as sock:
            self.assertNotEqual(sock.connect_ex(("127.0.0.1", port)), 0, "Fixture server leaked")


if __name__ == "__main__":
    if len(sys.argv) == 3 and sys.argv[1] == "--exercise":
        raise SystemExit(exercise(sys.argv[2]))
    unittest.main()

