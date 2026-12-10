---
name: webapp-testing
description: Test, verify, and debug local web applications, especially SPAs, with Python Playwright. Use for browser reconnaissance, UI regression checks, screenshots, and browser diagnostics, not application implementation.
license: Complete terms in LICENSE.txt
---

# Webapp testing

Adapted from [Anthropic's webapp-testing skill](https://github.com/anthropics/skills/tree/b9e19e6f44773509fbdd7001d77ff41a49a486c1/skills/webapp-testing) at `b9e19e6f44773509fbdd7001d77ff41a49a486c1`. This adaptation replaces network-idle readiness, adds uv setup and optional CDP attachment, hardens server cleanup, and supplies bounded, configurable diagnostics and interaction examples. The upstream `static_html_automation.py` is replaced, not retained; serve HTML over HTTP for origin-correct behavior.

## Setup

Use the installed skill's absolute directory, not the target app's working directory. For a checkout, set `SKILL_DIR` to the resolved `agents/skills/webapp-testing` directory; for an installed skill, use its actual installation path.

```bash
SKILL_DIR="$HOME/.agents/skills/webapp-testing" # adjust to the actual installed location
export PLAYWRIGHT_BROWSERS_PATH="${XDG_CACHE_HOME:-"$HOME/.cache"}/webapp-testing/browsers"
uv run --isolated --no-project --no-config --with-requirements "$SKILL_DIR/requirements.txt" python "$SKILL_DIR/examples/element_discovery.py" --help
uv run --isolated --no-project --no-config --with-requirements "$SKILL_DIR/requirements.txt" python -m playwright install chromium
```

uv and Python are required; examples do not install packages or browsers themselves. The flags isolate the cached Python packages from the caller's active environment, project/workspace, and uv configuration, without creating a project venv or changing its dependencies. Installing Chromium downloads a browser and consumes disk space. Use the same exported browser-cache path for installation and every launched run. CDP-only runs require the Python package, but not a Playwright browser download. If launch reports missing Linux libraries, inspect the error and install distro prerequisites deliberately; `playwright install --with-deps chromium` may invoke a privileged package manager. Do not run privileged setup silently or disable browser sandbox/security settings to work around missing dependencies. To check imports without downloading a browser:

```bash
uv run --isolated --no-project --no-config --with-requirements "$SKILL_DIR/requirements.txt" python -c "from playwright.sync_api import sync_playwright"
```

Run each script's `--help` first. The server wrapper uses only the Python standard library:

```bash
python3 "$SKILL_DIR/scripts/with_server.py" --help
```

## Choose a path

- **Static HTML**: read the HTML for selector clues, then serve its directory with `python3 -m http.server 8000 --bind 127.0.0.1 --directory ./site`. Use `http://127.0.0.1:8000/`, not `file://`.
- **App already running**: target its URL directly. Do not wrap or stop an externally managed server.
- **App not running**: use `with_server.py` for one or more trusted local server commands and run verification after their TCP ports listen.
- **Need a new browser**: launch owned headless Chromium (default).
- **Need a logged-in or otherwise configured existing browser**: attach to a dedicated local Chromium debugging session with `--cdp-url`, with the user's permission.

## Reconnaissance, then regression

Inspect the rendered UI before choosing selectors. Navigate to DOM content loaded, then wait for a concrete app signal: visible role/text/test ID, expected URL, hidden loading state, enabled control, or a specific response followed by a UI assertion. Hydration can continue after a shell appears; select a signal that actually means the app is ready. The bundled examples require a visible CSS `--ready-selector`; adapt the script for other signals.

Do not use `networkidle` as a universal readiness gate. SPAs may poll forever, and a quiet network does not prove hydration. Do not use arbitrary sleeps as correctness checks. Use Playwright auto-waiting locators and retrying `expect` assertions.

```bash
uv run --isolated --no-project --no-config --with-requirements "$SKILL_DIR/requirements.txt" python "$SKILL_DIR/examples/element_discovery.py" \
  --url http://127.0.0.1:5173/ --ready-selector '[data-testid="app-ready"]' --output-dir /tmp/webapp-discovery
uv run --isolated --no-project --no-config --with-requirements "$SKILL_DIR/requirements.txt" python "$SKILL_DIR/examples/console_logging.py" \
  --url http://127.0.0.1:5173/ --ready-selector '[data-testid="app-ready"]' --output-dir /tmp/webapp-console
uv run --isolated --no-project --no-config --with-requirements "$SKILL_DIR/requirements.txt" python "$SKILL_DIR/examples/spa_verification.py" \
  --url http://127.0.0.1:5173/ --ready-selector '[data-testid="app-ready"]' \
  --button-name "Save" --expected-text "Saved" --output-dir /tmp/webapp-save
```

The first two are reconnaissance, not proof that a feature works. Discovery writes visible interactive-element summaries; console collection captures console messages, page exceptions, failed requests, and HTTP errors (HTTP 404/500 responses are not transport failures). Listeners are attached before navigation. Neither treats every console error as a failing test; choose app-specific assertions. `spa_verification.py` is a one-button/visible-text template: adapt the action and assertion to the real flow. Prefer accessible roles/names, then stable test IDs; avoid brittle CSS chains. For relevant SPA flows, verify client-side navigation plus back/forward history, direct deep links and reloads, async loading/error states, and narrow/wide layouts (repeat with e.g. --width 390 --height 844). A screenshot alone is not functional verification. Do not implement or fix application code as part of this skill; obtain explicit authorization before destructive interactions.

## Temporary servers

Single server (run from the application directory):

```bash
python3 "$SKILL_DIR/scripts/with_server.py" --server "npm run dev -- --host 127.0.0.1" --port 5173 --timeout 30 -- \
  uv run --isolated --no-project --no-config --with-requirements "$SKILL_DIR/requirements.txt" python "$SKILL_DIR/examples/spa_verification.py" \
  --url http://127.0.0.1:5173/ --ready-selector '[data-testid="app-ready"]' --button-name Save --expected-text Saved
```

Multiple servers, paired in order:

```bash
python3 "$SKILL_DIR/scripts/with_server.py" \
  --server "cd backend && uv run python server.py" --port 3000 \
  --server "cd frontend && npm run dev -- --host 127.0.0.1" --port 5173 -- \
  uv run --isolated --no-project --no-config --with-requirements "$SKILL_DIR/requirements.txt" python "$SKILL_DIR/examples/element_discovery.py" \
  --url http://127.0.0.1:5173/ --ready-selector '[data-testid="app-ready"]'
```

To attach while using the wrapper, append `--cdp-url http://127.0.0.1:9222` to the example command after `--`; the wrapper manages app servers, not Chrome.

POSIX only; Windows process-tree ownership is not supported. Server strings are trusted shell commands; the command after `--` is executed as argv, not shell text. TCP readiness only proves a listener exists, not that the app or a database is ready. Ports must be unique and initially unoccupied. The wrapper rejects existing listeners rather than reusing or killing them. Do not race another launcher for the same ports.

The wrapper returns the verification command's exit code (signal exits use 128 + signal), or nonzero on setup failure. It terminates owned process groups on success, failure, startup timeout, SIGINT, and SIGTERM, escalating to SIGKILL after a bounded grace period. Descendants must remain in their inherited process groups: do not daemonize, use `setsid`, or start system services from these commands. SIGKILL of the wrapper cannot run cleanup.

## Existing Chromium via CDP

Use a **dedicated non-default profile**, never your daily browser profile. Log into that dedicated session manually before attachment if needed. An ordinary Chrome session without remote debugging enabled cannot be attached. A typical manually started session (adjust the executable for your system):

```bash
chromium --remote-debugging-address=127.0.0.1 --remote-debugging-port=9222 \
  --user-data-dir="$HOME/.cache/webapp-testing-chromium" about:blank
uv run --isolated --no-project --no-config --with-requirements "$SKILL_DIR/requirements.txt" python "$SKILL_DIR/examples/element_discovery.py" \
  --url http://127.0.0.1:5173/ --ready-selector '[data-testid="app-ready"]' --cdp-url http://127.0.0.1:9222
```

CDP exposes control of the browser and its authenticated state. Never expose its port to the network or use an untrusted endpoint/proxy. Examples accept only literal loopback hosts (`localhost`, `127.0.0.1`, `[::1]`) with HTTP(S)/WS(S) schemes and no credentials. Keep localhost resolving to loopback; do not use redirects/tunnels to remote endpoints. The scripts do not launch, install, or relaunch a CDP browser, and fail clearly if attachment fails.

Attachment creates a fresh page in the existing default context, sets viewport/timeouts on that page only, closes only that page, and disconnects the client. It never navigates existing tabs, clears state, changes shared context defaults, closes the context/browser, or starts/stops shared tracing. CDP is Chromium-only and has lower fidelity than a Playwright-launched session. Cookies/storage and the effects of your interactions are shared; attachment is not isolation. Owned mode closes its page, context, and browser on success or failure.

## Evidence and failure reporting

Use `--width`/`--height` (default 1280×800), `--timeout-ms` (default 10000), and `--output-dir`. Without an output path a fresh temporary directory is printed. Examples save screenshots and structured diagnostics; failures add `error.json` with URL/viewport and attempt `failure.png`. Failed owned interaction checks save `trace.zip`; CDP checks never touch shared tracing.

Report the URL, viewport, exact repro/actions, expected and actual result, failed assertion, and artifact paths. Inspect visual evidence rather than inferring correctness from an exit status. Traces, DOM text, URLs, screenshots, and logs can contain cookies, tokens, personal information, or authenticated content: use disposable accounts, store artifacts outside the repository, review/redact before sharing, and remove them when finished.

Checks for the skill itself:

```bash
python3 -m unittest discover -s "$SKILL_DIR/tests" -p 'test_*.py'
# Requires explicit browser installation above:
uv run --isolated --no-project --no-config --with-requirements "$SKILL_DIR/requirements.txt" python -B -m unittest discover -s "$SKILL_DIR/tests" -v
```
