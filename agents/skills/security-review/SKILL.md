---
name: security-review
description: Review a proposed code or configuration change for concrete security regressions at project trust boundaries. Use for a security pass on a diff, not a general dependency audit.
---

# Security review

Start with the requested change and the actual diff. Use any review handoff as a pointer, not as evidence. Ask: **what can someone now read, write, or cause the project to do that they could not before?**

- Follow a changed path only far enough to identify who controls the input, what data or action it reaches, and which check protects it. Look at nearby callers, configuration, or tests when they settle one of those questions. For example, if a change logs a request, check which fields reach the log and whether credentials are redacted there.
- Review the project's use of library APIs against their documented contracts. Stop at that boundary: an unsafe argument supplied by this project is in scope; a hypothetical buffer bug inside a standard library is not. Do not broaden the review into a dependency hunt, probe a running service, or build an exploit. Keep the review read-only.
- Report a finding only if the change introduces, exposes, or worsens it and you can explain the consequence from repository evidence. If one missing fact would change the conclusion, name that fact as an open question rather than promoting it to a finding.

Return a short Markdown handoff, most consequential finding first. For each finding, cite the file and symbol or line, explain the changed behavior and who or what it affects, and suggest the smallest corrective check or fix. Never copy secret values into the report. If there are no findings, say **“No concrete security regression found in the reviewed change”** and briefly identify what you checked. Stop there; there is no findings quota.
