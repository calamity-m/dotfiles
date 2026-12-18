---
name: comment-review
description: Review the comments and committed documentation in a change, and cut what does not earn its place. Use when reviewing a change for comments or docs that restate code, cite external trackers, justify the author, run long, or use needlessly complex language.
---

# Comment review

Every comment and document in a change must earn its place. The code says what it does. A comment is worth keeping only when it tells a future reader something the code cannot. Default to removal. Keep the review read-only.

Review comments, docstrings, READMEs, and other documentation added or changed in the diff. Raise a pre-existing comment only when the change makes it wrong.

## What to cut

### External references

A reader should not need to open a tracker, a chat thread or the conversation that produced the change to understand the code. Cut comments whose explanation lives elsewhere:

- `// Per PROJ-1234`, `// See Jira`, `// As per the acceptance criteria`, `// Requested by product`
- References to the implementation session: "the old approach", "the new method", "now", "as requested", "instead of the previous fix"

If the constraint behind the reference matters, state it in the comment. Otherwise, delete the comment. Ticket IDs belong in commit messages and PR descriptions. A link to a public upstream issue may accompany an explanation; it cannot replace one.

### Self-justification

Cut comments that defend the author's choice to an imagined reviewer:

- "This is the simplest approach that satisfies the requirement"
- "This is safe because callers always pass a valid ID"
- "Intentionally not handling X, as it is out of scope"
- "A workaround, but acceptable here since..."

Such comments usually rest on an unverified assumption, or on an instruction from whoever was steering the agent. Either the assumption holds and the code shows it through names, types or tests, or it does not and the comment hides a defect. Delete the comment, and flag the assumption when it needs checking.

To tell this apart from a legitimate *why*: a legitimate comment describes the problem, such as a protocol quirk, an upstream bug or an ordering constraint. Self-justification describes the author's decision.

### Restatement

Cut anything that narrates the code. It goes stale on the next change.

- Line comments that repeat the line: `// increment the counter`
- Docstrings that repeat the signature: `@param id the id`
- Step-numbered comments or section banners over straight-line code
- Documents that describe file layout, module structure or function-by-function mechanics

### Verbosity

Long comments go unread, and unread comments go stale. Most comments should be one short sentence. Shorten comments that are correct but long:

- Filler: "Note that", "It is worth mentioning", "Basically", "In order to"
- Hedging: "may potentially", "should generally", "in most cases"
- Multi-paragraph docstrings on small helpers
- Closing summaries, and the same point made twice
- History or examples the reader does not need to change the code safely

Propose the shorter text. Cut words until removing one more would lose a fact. If a comment needs a paragraph to explain what the code does, the code is too complex. Flag the code instead of polishing the comment.

### Complexity

Complexity is the enemy, in comments as much as in code. A comment that sounds smart but makes the reader work is worse than no comment. It costs time, and readers rarely admit they did not follow it, so its mistakes survive. Write for a tired developer seeing the code for the first time. Rewrite these in plain words, or cut them:

- Jargon and abstract nouns where plain words work: "leverages an idempotent reconciliation strategy" means "safe to run twice"
- Buzzwords that carry no fact: "robust", "elegant", "seamless", "performant", "first-class"
- Pattern or theory name-dropping that does not change what the reader does
- Musing: essays on design philosophy, surveys of trade-offs, what the code "aims to embody", what it might do one day
- Metaphors and clever phrasing that the reader has to decode

If a comment needs a second read, it has failed. If you cannot say what a comment means in plain words, it probably means nothing; remove it. Keep a technical term when it is the exact name a reader would search for, such as "exponential backoff" or "two-phase commit".

## What to keep

Keep a comment when its removal would likely lead a competent reader to break something or waste time:

- A non-obvious constraint from outside the code, stated in full
- A reason why the obvious alternative fails, when a future reader would otherwise reach for it
- A public contract that callers depend on: units, invariants, error conditions
- A `TODO` with a concrete trigger or owner

## Findings

Report one finding per line, ordered by how much noise it removes:

`[Remove | Rewrite] path:line — finding`

Quote the comment briefly. For **Rewrite**, give the replacement text. When a removed justification hides an assumption that may be false, say so. For example:

`[Remove] src/sync.ts:42 — "Per PLAT-881, retries are capped at 3." The ticket is the only explanation. If the cap matters, state why, such as "Upstream rate-limits after 3 attempts per minute".`

`[Remove] src/cache.rs:88 — Six lines arguing that a Mutex suffices "since contention is expected to be low". Nothing measures contention; raise it in code review if it matters.`

`[Rewrite] lib/parse.py:15 — The docstring restates the parameters. Replace it with "Raises ValueError on a trailing delimiter."`

`[Rewrite] internal/sync/apply.go:30 — "Leverages an eventually-consistent reconciliation strategy to guarantee idempotent convergence." Replace it with "Safe to run twice; the second run changes nothing."`

If nothing needs cutting, say "No findings" and name the scope reviewed.
