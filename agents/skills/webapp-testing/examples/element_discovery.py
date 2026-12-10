#!/usr/bin/env python3
# Adapted from anthropics/skills webapp-testing at b9e19e6f44773509fbdd7001d77ff41a49a486c1.
# Changed: CLI, rendered readiness, bounded execution, artifacts, and optional CDP ownership.
# Apache-2.0; see ../LICENSE.txt.
from browser_session import arguments, run, save_json


def discover(page, output, _args):
    elements = page.locator("button, a, input, select, textarea, [role=button], [data-testid]")
    visible = []
    for element in elements.all():
        if element.is_visible():
            visible.append({
                "tag": element.evaluate("element => element.tagName.toLowerCase()"),
                "role": element.get_attribute("role"),
                "label": element.get_attribute("aria-label"),
                "text": element.evaluate("""element => (
                    (element.namespaceURI === "http://www.w3.org/1999/xhtml"
                        ? element.innerText : element.textContent) || ""
                ).slice(0, 200)"""),
                "test_id": element.get_attribute("data-testid"),
                "input_type": element.get_attribute("type"),
            })
    save_json(output / "elements.json", visible)


if __name__ == "__main__":
    raise SystemExit(run(arguments("Inspect visible interactive elements; review artifacts for sensitive data."), discover))
