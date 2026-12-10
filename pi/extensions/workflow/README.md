# Local workflows (`/wf`)

Apply the dotfiles with `mise dot apply` and `/reload` Pi. Workflows appear in slash-command autocomplete as `/wf:<name>`. Type the task right after the command; no `--` separator is needed. With the `bug-hunt`, `security-review`, `code-review`, and `test-review` skills loaded, run `/wf:hardcore-review Review the current change`. Approve the initial context step; after the precursor check passes, all four reviewers can run in parallel. `test-review` looks for important changed behaviors and edge cases that existing tests don't exercise or assert. After vetting, `report-compilation` generates a Markdown report of confirmed findings.

`/wf` lists definitions and their validation errors. Run `/reload` after adding or removing workflow files to refresh the slash-command list. Edits to existing definitions still take effect on the next invocation. The original `/wf run` syntax remains available, including for `--approve-each`.

```text
/wf:tiny Review the current change
/wf run tiny --approve-each -- Review the current change
/wf status [run-id]
/wf pause
/wf resume <run-id>
/wf retry <run-id> <node-id>
/wf cancel [run-id]
```

In the terminal UI, `/wf status` without an ID opens the run picker. It shows this session's run first, then recent runs. Select a run to see its steps and any available **Resume** or **Retry** actions. Select a step to read its report or failure diagnostic. Scroll with the arrow or page keys, press `Esc` to go back, or press `i` to append the preview to your prompt draft without sending it. Large reports show up to 64 KiB; the saved artifact is unchanged. The run detail view refreshes once a second while open and keeps the highlighted step selected. The history picker and an open report are snapshots; a pending approval prompt takes precedence over the detail view. `/wf status <run-id>` and non-terminal clients retain the text summary with IDs and paths.

Commands return after scheduling. One run at a time per Pi runtime; another Pi cannot take a live run. A run has no background service. Pausing stops new dispatch but lets active children finish; it dismisses pending worker approvals and denies new requests while paused. Reloading, switching sessions or quitting interrupts active children. Cancel terminates the run permanently.

## Software factory

Run `/wf:software-factory Implement the plan in <path>` (or supply a task directly). This standalone workflow does an implementation, a review, and a judgment in each of up to three rounds. It does not invoke `hardcore-review`. Approve each implementation round separately. Review and judgment use the built-in inspection tools, not shell or editing tools; the implementer runs checks and reports the results.

The judge's `DONE` ends the run successfully. `REVISE` offers the next implementation round with the original task and the judge's accepted findings. `BLOCKED`, or `REVISE` on the last round, ends the run as `incomplete`. Open the latest judge report in `/wf status` for remaining work or the blocker; start a new run to continue from that report. Unused rounds show as `skipped`. A malformed verdict is a failed step instead: retry the judge without redoing the implementation or review.

## Write a definition

Only `<agentDir>/workflows/*.ts` is discovered (normally `~/.pi/agent/workflows/`, symlinked to `pi/workflows/`). Imports **execute trusted user TypeScript**, not project configuration. Export plain data; you can generate it in the definition. Example `tiny.ts`:

```ts
export default {
  name: 'tiny',
  maxConcurrency: 2,
  nodes: [
    { id: 'outline', instruction: { prompt: 'List the changed behaviors.' }, tools: ['read', 'grep', 'find'] },
    { id: 'bugs', instruction: { skill: 'bug-hunt' }, approval: 'manual' },
    { id: 'summary', dependsOn: ['outline', 'bugs'], instruction: { prompt: 'Summarize the findings and cite the evidence.' } },
  ],
};
```

See [`types.ts`](types.ts) for the contract. Names match filenames; IDs use lowercase letters, digits, hyphens and underscores, starting with a letter or digit. IDs/dependencies must be unique. No cycles or executable node callbacks. Dependencies default to `[]`, concurrency to 3, approval to `auto`. Independent ready nodes run in definition order up to the limit; a node only runs if **every** dependency succeeds.

Each node gets a fresh Pi RPC session in the original cwd. Its saved `input.md` is submitted as the prompt and contains only its instruction, original task, and direct dependencies’ Markdown outputs in dependency-list order—not conversations or implicit ancestors. Combined input over 1 MiB fails instead of truncating. Skills are resolved by loaded name and invoked with native `/skill:name` using the recorded skill path. Changing the skill file prevents a new attempt using it; start a new run. Referenced assets and workspace files are not snapshotted.

Model (`provider/model`), thinking level, and active tool names are snapshotted from the parent; individual node overrides **replace**, not merge. `tools: []` selects no direct tools. Children load normal trusted extensions/providers/MCP. Missing parent-only tools, mismatched models, clamped thinking, stale skills and child authentication failures are errors, not fallback behavior. Configure the same provider/extension in the child, or change the definition and start a new run. Tool selection does not constrain everything reachable through codemode or MCP. Session isolation is **not a sandbox**: Bash, extensions and concurrent nodes share the working tree and can have side effects.

## Gates and recovery

A node can set `requiredFirstLine` to an exact verdict such as `PASS`. If its report starts with anything else, the attempt fails and dependents do not run. The report is saved in `output.md` for inspection; after addressing the blocker, retry the gate. This checks the reported verdict, not the underlying build or test process independently.

For routing, set `verdicts` instead, for example `{ DONE: 'ok', REVISE: 'ok', BLOCKED: 'incomplete' }`. Keys are exact uppercase first-line tokens (letters, digits, `_` and `-`, starting with a letter). Undeclared tokens fail the step. A declared token commits the report as a successful step; `incomplete` means the run ends `incomplete` if all steps otherwise succeeded or were skipped. On a dependent node, `when: { source: 'judge', verdict: 'REVISE' }` requires that verdict from the named direct dependency. A different valid verdict skips the node, and a skipped dependency skips any node that requires it. A failed dependency still blocks work rather than acting as a verdict. Use [`unrollRounds`](rounds.ts) to generate round-scoped IDs and refer to the previous round while building a finite DAG; see [`software-factory.ts`](../../workflows/software-factory.ts).

`manual` gates (or all nodes with `--approve-each`) show a batch of ready nodes, settings and dependency paths. Approve authorizes the displayed attempts; dismiss/remain paused launches none of them. With no UI a gate pauses. Resume reoffers undecided gates; already-approved, not-yet-started attempts retain their approval. Cancel or shutdown invalidates an outstanding dialog.

### Worker sandbox approvals

Launch approval does **not** authorize sandbox escalation. A sandboxed worker can request `bash({ unsandboxed: true, ... })` or `bash({ network: true, ... })`; pi-bwubblewap's per-command approval is forwarded through RPC to the parent session. The parent shows the workflow, run, step, attempt, working directory and full request. In the terminal, page through long commands with `PgUp`/`PgDn` or `Home`/`End`, then choose an option with the arrows and `Enter`. The default is dismissal; `Esc` denies. Allowing one request does not disable sandboxing or approve later commands. Existing sandbox-policy allowlists still apply.

Worker approval dialogs and launch gates are serialized; an approval closes the workflow browser rather than stacking over it. No parent UI, a UI error, dismissal or request timeout cancels the request. Pause dismisses pending requests; cancel, shutdown, or worker exit invalidates outstanding approvals, and late answers cannot grant access. A denied command is not run; the worker receives the sandbox's denial and can continue or report a blocker. Resume/retry does not replay a previous permission grant.

The bridge supports extension `select` and `confirm` dialogs (including sandbox approvals); `input` and `editor` requests are cancelled. Worker notifications and status updates remain in the transcript and are not mirrored into the parent UI. This does not add live worker status to `/wf status`.

Run data is private to your account under `<agentDir>/workflow-runs/<run-id>/`: `state.json` contains the versioned graph/settings, task, statuses and attempts. `<node>/attempt-N/` contains `input.md`, `events.jsonl`, `stderr.log`, Pi `sessions/`, and on success `output.md`. The event log includes worker UI requests and parent decisions as `workflow_ui_response` records. Output is committed before success. Inspect errors and side effects before retrying. A failed branch blocks its dependents, not independent siblings. Resume uses the saved graph, does not rerun successes and does not replay failures. Retry only a failed/interrupted node; this creates a fresh attempt and requires fresh approval if gated. A checked handoff fails if a saved output is missing or edited. Neither retry nor crash recovery promises exactly-once effects.

Requires Linux `/proc`, util-linux `flock`, `node` and `pi` on PATH. The runtime locks each run and records PID/start time. A supervisor holds ownership during worker cleanup and watches a liveness pipe; termination escalates from TERM to KILL for the worker process group. Do not delete lock files to take over a live run, or deliberately detach tools from the worker group. Inspect and stop any remaining workers before recovery. Transcripts, inputs and outputs may contain sensitive project data. Nothing is automatically pruned: remove the entire run directory manually **only after it has stopped**.

Tests: `node --test pi/tests/*.test.mjs` (Node 24+, no credentials required).
