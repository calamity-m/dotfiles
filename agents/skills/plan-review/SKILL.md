---
name: plan-review
description: Review an implementation plan before it is approved. Check its claims against the repository, raise its gaps, such as missing work, unhandled cases, and open decisions, and test whether its approach and verification would work. Use when asked to review, critique, or challenge a plan, such as a file under .agents/plans/.
disable-model-invocation: true
---

# Plan review

Review the plan, not its author. A plan is a set of claims about the repository and a prediction that its steps will reach the goal. Review it in two ways: check what it says against the code, and look for what it leaves out. Take an adversarial stance. Keep the review read-only: do not edit the plan, implement any part of it, or run commands that change the worktree.

## Establish scope

- Review the plan you are given. If none is named, use the most recently modified file under `.agents/plans/`. If that is not clearly the intended plan, ask; in a non-interactive run, name the file you chose.
- If you wrote the plan in the current conversation, you are poorly placed to review it. Ask a read-only subagent to read and follow this skill's SKILL.md, giving it that file's path, the plan path, and the original request but not your reasoning. Verify what it reports before passing it on.
- Compare the plan's goal with the original request when you have it. If you only have the plan, review it against its own stated goal and say so.
- Checked items mean the plan is partly implemented. Confirm the checked work exists, and review the rest against the code as it is now.
- Treat recorded decisions and non-goals as the requester's choices. Challenge one only with evidence that it conflicts with the goal or cannot work in this repository, not as a matter of preference.

## Questions to resolve

- **Are the plan's claims true?** Open every file, symbol, signature, command, configuration key, and test the plan names. Check that each exists and behaves as described. Plans often describe an API from its name, cite a helper that does something slightly different, or give a test command that does not exist. A false premise early in a plan invalidates the steps built on it.
- **Does the approach reach the cause?** Trace one concrete case from the problem or desired behavior through the planned change to an observable result. A plan can complete every step and still miss the goal, for example by suppressing duplicate notifications in the UI while the job still runs twice on the server. Check that each success criterion is observable and that the planned work would make it true.
- **Can the phases be done in order?** Each phase should depend only on earlier ones and leave the repository working. Flag a phase whose verification needs later work, or a split that leaves a broken intermediate state.
- **Would the verification catch a failure?** For each verification step, ask what regression would slip through. Check that the commands exist and run the stated tests, that the tests named for risky paths would fail if those paths broke, and that "passes" or "no errors" is not the only expected outcome where behavior matters.
- **Does the plan do more than the goal needs?** Flag work nothing requires: speculative options, premature abstraction, or refactoring along the way. When an existing pattern or a simpler design would do, name it and what it saves.

## Find the gaps

A gap is something the plan needs but does not contain. There is no text to react to, so a review that only checks what the plan says will miss them. Look for gaps deliberately by matching what the plan should cover against what it does:

- **Request to phases.** Each requirement in the original request or the plan's goal should be delivered by a phase, and each success criterion should have a verification step. Name any that are not.
- **Changes to consumers.** Search for whatever uses each thing the plan changes: callers of a changed signature, readers of a changed file format or schema, data persisted by the current version, configuration, documentation, and tests that assert the old behavior. Name each one the plan leaves out.
- **Behavior to its other cases.** For each behavior the plan adds or changes, check that it says what happens off the main path: invalid or empty input, an error part way through, retry or cancellation, concurrent use, upgrade from existing state, and how to back the change out. Raise the cases that apply to this change and skip those that do not.
- **Assumptions to evidence.** Name facts the plan depends on but never establishes, such as how an external service responds, whether a dependency supports a feature, or who else calls an internal API.
- **Decisions to answers.** Name choices the plan leaves open, such as an undecided "X or Y", or a step where two competent implementers would produce different behavior. Leave out detail an implementer can settle from the code.

Raise every gap you find; do not drop one because you cannot prove it causes a defect. The plan's silence is the evidence, together with what shows the gap matters: the request, a code path, or a failure case. If you can show the consequence, report the gap as a finding. If you cannot tell whether it matters, list it as an open question.

## Findings

Report supported issues, most consequential first, one per line:

`[Severity | Issue] plan section or line — finding`

Use **Critical** when the plan cannot reach its goal as written or would cause irreversible harm, such as data loss, and must be revised before approval; **Serious** for a material gap or error that an implementer would hit or that would let a defect ship; **Nit** for a minor correction. Choose the issue type that best explains the finding: **Premise** (a claim about the repository or problem is false), **Gap** (something the plan needs but does not contain), **Approach** (the design misses the cause, its phases cannot run in order, or a simpler sound design exists), **Scope** (work the goal does not need), **Verification** (checks that are missing, wrong, or cannot fail), or **Ambiguity** (a consequential choice left to the implementer).

Cite the repository evidence by path and line or symbol, state the consequence for the implementation, and name the smallest change to the plan that resolves it. For example:

`[Critical | Premise] Phase 2, cache invalidation — The plan relies on Store.save emitting a change event, but it writes straight to disk (src/store.ts:118) and no event exists, so invalidation never fires. Add the event in phase 1 or invalidate in the caller.`

`[Serious | Gap] Phase 1, config rename — Renaming retryLimit misses its second reader, src/worker/pool.ts:42, which would silently fall back to the default. Add that file to the phase checklist.`

`[Serious | Gap] Phase 2, import command — The plan covers a successful import but not one that fails part way. Rows are written in batches without a transaction (src/import/run.ts:57), so a failed import leaves partial data and a rerun duplicates it. Decide whether to wrap the import in a transaction or make reruns skip existing rows.`

A finding needs checkable evidence; for a gap, that is the plan's silence and what shows it matters. After the findings, list open questions: gaps and concerns you could not settle, each with the fact that would settle it. Do not rewrite the plan or grade its prose. If no finding survives inspection, say "No supported findings", name the plan and the claims you checked, and still list any open questions; do not describe the plan as approved.
