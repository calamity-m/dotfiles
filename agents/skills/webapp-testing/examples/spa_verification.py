#!/usr/bin/env python3
# New interaction template accompanying the adapted Anthropic webapp-testing skill.
# Source: anthropics/skills b9e19e6f44773509fbdd7001d77ff41a49a486c1; Apache-2.0 (../LICENSE.txt).
from browser_session import arguments, run


def verify(page, _output, args):
    from playwright.sync_api import expect

    page.get_by_role("button", name=args.button_name, exact=True).click()
    expect(page.get_by_text(args.expected_text, exact=True)).to_be_visible(timeout=args.timeout_ms)


if __name__ == "__main__":
    raise SystemExit(run(arguments("Template: click one button and assert visible text, not universal app correctness.", interaction=True), verify, trace=True))
