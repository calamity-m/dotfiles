#!/usr/bin/env python3
# Adapted from anthropics/skills webapp-testing at b9e19e6f44773509fbdd7001d77ff41a49a486c1.
# Changed: CLI, readiness, structured console/page/transport/HTTP diagnostics, optional CDP.
# Apache-2.0; see ../LICENSE.txt.
from browser_session import arguments, run


def collect(_page, _output, _args):
    pass


if __name__ == "__main__":
    raise SystemExit(run(arguments("Collect diagnostics and a screenshot, not a regression verdict."), collect))
