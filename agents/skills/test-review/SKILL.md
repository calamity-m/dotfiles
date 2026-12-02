---
name: test-review
description: Review a change for missing or ineffective tests of important code paths, boundary cases, and failure behavior. Use when asked whether a change is adequately tested.
---

# Test review

Review the evidence that the changed behavior works, not whether the implementation is buggy. Honor the requested diff scope. Start from the actual diff and expected behavior; use any precursor report to locate tests and understand which checks ran. Keep the review read-only. Do not add tests, change fixtures, or update snapshots during review.

## Review the highest-risk paths

1. Trace the changed behavior from a caller or entry point to an observable result. Identify the decisions that matter for this change: the normal path, boundary inputs, rejection or partial failure, and retry, recovery, or concurrency if relevant. Do not invent unrelated edge cases or require a test for every line.
2. Find the relevant tests, including unchanged ones. Check that their setup reaches the intended branch and that their assertions would fail if the expected result or side effect regressed. A test name, a passing suite, and a coverage number do not establish this. Look for mocks that bypass the changed path, skipped tests, and assertions that miss the key distinction (for example, asserting the error but not that state was preserved).
3. If running a focused test helps, say which command ran and what it established. Do not run checks that mutate the shared worktree. If a test cannot be run or its coverage cannot be verified, state that limitation rather than assuming a gap.

## Findings

Report supported gaps, highest impact first. For each, cite the changed path and the nearest relevant test, suite, or test configuration. State the concrete input or sequence, what the current tests do or fail to assert, what regression could escape, and the smallest useful test with its expected outcome. Distinguish missing coverage from a demonstrated implementation bug. Do not recommend tests merely to raise a coverage percentage.

If there are no supported gaps, say “No supported test gaps” and briefly name the paths and assertions you checked. If the review is blocked, say what evidence you could not inspect; do not present an incomplete review as a clean one.
