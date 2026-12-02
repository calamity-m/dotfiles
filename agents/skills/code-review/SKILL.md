---
name: code-review
description: Review a proposed change for correctness, maintainability, complexity, and repository conventions. Use for code reviews, PR or MR reviews, and reviews of changes on a branch.
---

# Code review

Review the change, not the author. Take an adversial stance. Start with the requested outcome and the actual diff. If a precursor review is available, use its results to focus your inspection; a passing build is not evidence that the behavior is right. Keep the review read-only.

## Questions to resolve

- **Does the change fix the cause or hide the symptom?** Trace one concrete case from input to observed behavior. For example, suppressing duplicate notifications in the UI may leave a job running twice on the server. Check where the invariant first breaks before recommending a different fix.
- **Is the promised behavior itself correct?** Separate “implements the spec” from “produces the intended outcome.” Evaluate deliberate tradeoffs, exclusions, and compatibility promises against actual callers. For ranking changes, compare representative competing results under the defaults; a formula test with custom weights does not establish which result users see first. Say what a test proves and what it leaves open.
- **What else can go wrong on the changed path?** Don't stop at the first obvious issue. For a multi-step write, check both what survives a partial failure and whether each write targets the right record. For shared UI state, check what a second instance observes. Choose cases relevant to this diff rather than cataloguing hypothetical edge cases.
- **Does the complexity pay for itself?** Compare the change with nearby code and repository conventions. Flag duplication, indirection, or premature abstraction when you can name the cost: for example, a new state transition must now be kept in sync in three places. Mention style inconsistencies proportionately; don't bury a behavioral defect under nits.

## Findings

Report supported issues, most consequential first, one per line:

`[Severity | Issue] path:line or symbol — finding`

Use **Critical** for a demonstrated blocker to accepting the change; **Serious** for a material issue that needs resolution or clarification; **Nit** for a minor correction or preference. Choose the issue type that best explains the finding: **Bug** (incorrect behavior), **Complexity** (maintenance cost), **Doc** (misleading or missing documentation), or **Approach** (design or choice of solution).

State the condition, evidence, and consequence directly and respectfully. Distinguish an introduced issue from one the change exposes or preserves; report a pre-existing issue only when it bears on this change. Where useful, name a focused correction or check. For example:

`[Serious | Bug] ui/dialog.ts:open — The new handler sets the shared open flag rather than the selected dialog ID. With two dialogs mounted, clicking either trigger opens both.`

A finding needs a code path, test result, or other checkable evidence. Don't present an unverified suspicion as a defect or claim to have run a check you didn't run. If no finding survives inspection, say “No supported findings” and briefly identify the scope reviewed.
