---
name: test-review
description: Review a change for missing or ineffective tests of important code paths, boundary cases, and failure behavior. Use when asked whether a change is adequately tested.
---

# Test review

Review the evidence that the changed behavior works, not whether the implementation is buggy. Start from the actual diff and expected behavior; if a prior review report was provided, use it only to locate tests and understand which checks ran. Keep the review read-only. Do not add tests, change fixtures, or update snapshots during review.

## Establish scope

- Follow an explicit scope on any branch. For unstaged changes, compare the working tree against the index and inspect relevant untracked files separately. For staged changes, compare the index against `HEAD`.
- If no scope is given, check the current branch, default branch, remotes, and upstream tracking. On a topic branch, compare it against the default branch. Otherwise review staged and unstaged changes together. Ask for clarification only if the intended comparison is still unclear.
- Read the diff of the tests themselves. Deleted tests, weakened or removed assertions, new `skip`/`xfail`/`only` markers, loosened matchers, and snapshots regenerated to match new output are high-signal: each can hide a regression the old test caught.

## Review the highest-risk paths

1. Trace the changed behavior from a caller or entry point to an observable result. Identify the decisions that matter for this change: the normal path, boundary inputs, rejection or partial failure, and retry, recovery, or concurrency if relevant. Do not invent unrelated edge cases or require a test for every line.
2. Find the relevant tests, including unchanged ones. A test name, a passing suite, and a coverage number do not establish that behavior is tested. For each relevant test, check both that it reaches the changed code and that it would fail if that code regressed. Reason through a mutation: invert the key condition, drop the side effect, or return a wrong value, then name which assertion would fail. If none would, the test does not cover the path. Look for tests that cheat:
   - **Vacuous (cannot fail):** no assertions, `assert true == true`, only "does not throw", only truthiness or non-null, a count or type check where the value matters, or assertions on the input or a fixture the test set up itself. It exists to produce a green tick or coverage, not evidence.
   - **Enshrines (locks in unverified behavior):** the test can fail, but only when someone changes the behavior, right or wrong. Ask where each expected value came from: the requirement or intent, or the implementation's own output. Values pasted from a run, regenerated snapshots, and approval or golden files that no one checked against intent pin bugs and assumptions as if they were correct, and make the correct fix look like a regression. A deliberate characterization test that says it records current behavior is fine; one presented as correct behavior is not.
   - **Fitted to pass:** the code or test was bent to get green rather than to be right: special-casing the test's input, stubbing out the failing dependency, loosening a matcher until it passes, or production changes that only make sense given the test.
   - **Never reaches the path:** setup, flags, or data that route around the changed branch; early returns; an unreached error handler; a test that passes whether or not the code ran, such as an assertion inside a callback that never fires or an un-awaited promise.
   - **Tests the mock:** the changed logic is stubbed out, or expectations restate what the mock was told to return, so the real code never runs.
   - **Mirrors the implementation:** the expected value is computed with the same logic as the code under test, so a wrong rule passes.
   - **Misses the key distinction:** asserts the error but not that state was preserved, or the happy result but not the side effect.
   - **Unreliable:** depends on timing, ordering, randomness, or shared state, so a pass is weak evidence.
   - **Wrong level:** a unit test over a seam where only an integration test would catch the failure, such as the wiring between components.
3. If running a focused test helps, say which command ran and what it established. Prefer a read-only way to run it; if the runner writes caches or build output into the worktree, use a temporary copy or `git worktree` or skip the run and say so. If a test cannot be run or its coverage cannot be verified, state that limitation rather than assuming a gap.
4. If the repository has no test infrastructure for the changed area, report that as a limitation, not as a gap in the change. Name the cheapest manual verification that would exercise the path.

## Findings

Report supported gaps, ordered by severity. For each, cite the changed path and the nearest relevant test, suite, or test configuration. State the concrete input or sequence, what the current tests do or fail to assert, what regression could escape, and the smallest useful test with its expected outcome. Distinguish missing coverage from a demonstrated implementation bug. Do not recommend tests merely to raise a coverage percentage.

Use the format `[Severity | Issue] path:line or symbol — finding`.

Severity reflects the cost of the regression that could escape:

- **Critical:** data loss or corruption, a security or permission boundary, or irreversible side effects. Also a test change that removes the only check on such behavior.
- **Serious:** a silently wrong result or a broken main path, or a test that appears to cover the change but would pass if it regressed. Also a test that enshrines incorrect behavior, since it gives false assurance and resists the fix.
- **Nit:** loud, easily noticed failures, low-impact paths, or cosmetic weaknesses in existing tests.

Issue types: **Missing** (no test reaches the behavior), **Vacuous** (a test exists but cannot fail), **Ineffective** (it runs the code but would not fail on the regression that matters), **Enshrining** (it locks in unverified or incorrect behavior), **Weakened** (the change removes or loosens existing coverage), or **Unreliable** (flaky or order-dependent evidence).

If there are no supported gaps, say "No supported test gaps" and briefly name the paths and assertions you checked. If the review is blocked, say what evidence you could not inspect; do not present an incomplete review as a clean one.
