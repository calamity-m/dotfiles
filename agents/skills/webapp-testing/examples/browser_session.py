# New shared lifecycle helper for the adapted Anthropic webapp-testing examples.
# Source: anthropics/skills b9e19e6f44773509fbdd7001d77ff41a49a486c1; Apache-2.0 (../LICENSE.txt).
import argparse
from contextlib import contextmanager
import json
from pathlib import Path
import tempfile
from urllib.parse import urlsplit


def cdp_endpoint(value):
    try:
        parsed = urlsplit(value)
        if (
            parsed.scheme not in {"http", "https", "ws", "wss"}
            or parsed.hostname not in {"localhost", "127.0.0.1", "::1"}
            or parsed.username is not None
            or parsed.password is not None
            or parsed.fragment
            or parsed.port == 0
        ):
            raise ValueError()
        # Accessing port also rejects invalid/non-numeric ports.
        _ = parsed.port
    except ValueError:
        raise argparse.ArgumentTypeError("CDP endpoint must be a loopback HTTP/WebSocket URL without credentials")
    return value


def positive(value):
    number = int(value)
    if number <= 0:
        raise argparse.ArgumentTypeError("must be positive")
    return number


def arguments(description, interaction=False):
    parser = argparse.ArgumentParser(description=description)
    parser.add_argument("--url", required=True, help="Served application URL")
    parser.add_argument("--ready-selector", required=True, help="CSS selector visible when the app is ready")
    parser.add_argument("--output-dir", help="Artifact directory (default: new temporary directory)")
    parser.add_argument("--cdp-url", type=cdp_endpoint, help="Existing loopback Chromium debugging endpoint")
    parser.add_argument("--timeout-ms", type=positive, default=10000, help="Connection/action/assertion timeout (default: 10000)")
    parser.add_argument("--width", type=positive, default=1280)
    parser.add_argument("--height", type=positive, default=800)
    if interaction:
        parser.add_argument("--button-name", required=True, help="Exact accessible button name")
        parser.add_argument("--expected-text", required=True, help="Exact visible text after clicking")
    return parser.parse_args()


@contextmanager
def browser_session(args):
    from playwright.sync_api import sync_playwright

    with sync_playwright() as playwright:
        browser = context = page = None
        owned = not args.cdp_url
        try:
            if owned:
                browser = playwright.chromium.launch(headless=True, timeout=args.timeout_ms)
                context = browser.new_context()
            else:
                browser = playwright.chromium.connect_over_cdp(args.cdp_url, timeout=args.timeout_ms)
                if not browser.contexts:
                    raise RuntimeError("CDP browser has no existing default context")
                context = browser.contexts[0]
            page = context.new_page()
            page.set_viewport_size({"width": args.width, "height": args.height})
            page.set_default_timeout(args.timeout_ms)
            page.set_default_navigation_timeout(args.timeout_ms)
            yield page, context, owned
        finally:
            try:
                if page is not None:
                    page.close()
            finally:
                if owned:
                    try:
                        if context is not None:
                            context.close()
                    finally:
                        if browser is not None:
                            browser.close()
            # Exiting sync_playwright disconnects CDP without closing the external browser.


def listen(page, events):
    page.on("console", lambda message: events.append(
        {"type": "console", "level": message.type, "text": message.text}))
    page.on("pageerror", lambda error: events.append({"type": "pageerror", "text": str(error)}))
    page.on("requestfailed", lambda request: events.append(
        {"type": "requestfailed", "url": request.url, "failure": request.failure}))
    page.on("response", lambda response: events.append(
        {"type": "http_error", "url": response.url, "status": response.status}) if response.status >= 400 else None)


def save_json(path, value):
    path.write_text(json.dumps(value, indent=2) + "\n", encoding="utf-8")


def run(args, action, trace=False):
    output = Path(args.output_dir).expanduser() if args.output_dir else Path(tempfile.mkdtemp(prefix="webapp-testing-"))
    output.mkdir(parents=True, exist_ok=True)
    print(f"Artifacts: {output.resolve()}", flush=True)
    events = []
    try:
        with browser_session(args) as (page, context, owned):
            listen(page, events)
            recording = trace and owned
            if recording:
                context.tracing.start(screenshots=True, snapshots=True, sources=False)
            try:
                page.goto(args.url, wait_until="domcontentloaded")
                page.locator(args.ready_selector).wait_for(state="visible")
                action(page, output, args)
                page.screenshot(path=str(output / "screenshot.png"), full_page=True)
            except Exception:
                try:
                    page.screenshot(path=str(output / "failure.png"), full_page=True, timeout=args.timeout_ms)
                except Exception as screenshot_error:
                    events.append({"type": "artifact_error", "text": str(screenshot_error)})
                if recording:
                    context.tracing.stop(path=str(output / "trace.zip"))
                    recording = False
                raise
            finally:
                if recording:
                    context.tracing.stop()
        return 0
    except Exception as error:
        save_json(output / "error.json", {"url": args.url, "viewport": {"width": args.width, "height": args.height}, "error": str(error)})
        print(f"Browser check failed: {error}\nCheck uv requirements, explicit Chromium installation/system libraries, or the existing CDP endpoint.", flush=True)
        return 1
    finally:
        save_json(output / "diagnostics.json", events)
