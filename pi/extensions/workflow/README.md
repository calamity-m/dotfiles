# Local workflows (`/wf`)

Apply the dotfiles with `mise dot apply` and `/reload` Pi. Workflows appear in slash-command autocomplete as `/wf:<name>`. Type the task right after the command; no `--` separator is needed. With the `bug-hunt`, `security-review`, `code-review`, and `test-review` skills loaded, run `/wf:hardcore-review Review the current change`. Approve the initial context step; after the precursor check passes, all four reviewers can run in parallel. `test-review` looks for important changed behaviors and edge cases that existing tests don't exercise or assert. After vetting, `report-compilation` generates a Markdown report of confirmed findings.

`/wf` and `/wf list` list definitions and their validation errors without invoking callbacks. Run `/reload` after adding or removing workflow files to refresh the slash-command list. Edits to existing definitions still take effect on the next invocation. The original `/wf run` syntax remains available, including for `--approve-each`.

```text
/wf:tiny Review the current change
/wf run tiny --approve-each -- Review the current change
/wf status [run-id]
/wf pause
/wf resume <run-id>
/wf retry <run-id> <node-id>
/wf cancel [run-id]
```

In the terminal UI, `/wf status` without an ID opens the run picker. It shows this session's run first, then recent runs. Select a run to see its steps and any available **Resume** or **Retry** actions. Running agent steps show elapsed time, the current tool/command or model phase, and time since the last event. Select a running agent for a live preview of tool output, recent results/errors, assistant text and stderr. Running callbacks are labeled **Running local TypeScript** and have no worker activity or logs. Both previews show the saved report when the step finishes. Thinking content is not included in the activity preview. A quiet tool or model can legitimately emit no events; the event age is not a hang detector. The footer counts completed steps, not progress within a step, and names running steps.

The run detail and live step preview refresh every second. Older workers without activity snapshots use a bounded log suffix marked **Log preview**; earlier activity and elapsed time may be unavailable, and event age uses log modification time. Completed-step reports and the history picker remain snapshots. Scroll with the arrow or page keys, press `Esc` to go back, or press `i` to append the preview to your prompt draft without sending it. Large reports show up to 64 KiB; the saved artifact is unchanged. Approval prompts take precedence over the browser. `/wf status <run-id>` and non-terminal clients retain text summaries with IDs and paths, now including running-step activity.

Commands return after scheduling. One run at a time per Pi runtime; another Pi cannot take a live run. A run has no background service. Pausing stops new dispatch but lets active attempts finish; it dismisses pending worker approvals and denies new worker requests while paused. Cancel ends the run permanently. Cancel, reload, session switches and quit signal active attempts to stop.

## Software factory

Run `/wf:software-factory Implement the plan in <path>` (or supply a task directly). This standalone workflow does an implementation, a review, and a judgment in each of up to three rounds. It does not invoke `hardcore-review`. Approve each implementation round separately. Review and judgment use the built-in inspection tools, not shell or editing tools; the implementer runs checks and reports the results.

The judge's `DONE` ends the run successfully. `REVISE` offers the next implementation round with the original task and the judge's accepted findings. `BLOCKED`, or `REVISE` on the last round, ends the run as `incomplete`. Open the latest judge report in `/wf status` for remaining work or the blocker; start a new run to continue from that report. Unused rounds show as `skipped`. A malformed verdict is a failed step instead: retry the judge without redoing the implementation or review.

## Write a definition

Only `<agentDir>/workflows/*.ts` is discovered (normally `~/.pi/agent/workflows/`, symlinked to `pi/workflows/`). Imports **execute trusted user TypeScript**, not project configuration. Export a workflow definition; you can generate its nodes in the module. Keep top-level code free of workflow side effects: listing or validating a definition can import it. Example `tiny.ts`:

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

See [`types.ts`](types.ts) for the contract. Names match filenames; IDs use lowercase letters, digits, hyphens and underscores, starting with a letter or digit. IDs/dependencies must be unique. No cycles. Each node declares exactly one of `instruction` (agent) or `run` (callback). Both use the same dependency, approval, and report gates. Dependencies default to `[]`, concurrency to 3, approval to `auto`. Independent ready nodes run in definition order up to the limit; a node only runs if **every** dependency succeeds.

By default each agent starts a fresh Pi RPC session. Its working directory is the original run directory unless it opts into a [directory handoff](#directory-handoff). Its saved `input.md` is submitted as the prompt and contains only its instruction, original task, and direct dependencies’ Markdown outputs in dependency-list order—not conversations or implicit ancestors. Combined input over 1 MiB fails instead of truncating. Skills are resolved by loaded name and invoked with native `/skill:name` using the recorded skill path. A skill marked `disable-model-invocation: true` can still be invoked explicitly by a DAG node; that flag only prevents the model from selecting it automatically. Changing the skill file prevents a new attempt using it; start a new run. Referenced assets and workspace files are not snapshotted.

Model (`provider/model`), thinking level, and active tool names are snapshotted from the parent; individual node overrides **replace**, not merge. `tools: []` selects no direct tools. Children load normal trusted extensions/providers/MCP. Missing parent-only tools, mismatched models, clamped thinking, stale skills and child authentication failures are errors, not fallback behavior. Configure the same provider/extension in the child, or change the definition and start a new run. Tool selection does not constrain everything reachable through codemode or MCP. Session isolation is **not a sandbox**: Bash, extensions and concurrent nodes share the working tree and can have side effects.

### Local TypeScript callbacks

A `run` callback executes in Pi's process without a model session. It cannot set `model`, `thinking`, or `tools`. Add a node like this after an `inspect` step:

```ts
{
  id: 'prepare',
  dependsOn: ['inspect'],
  approval: 'manual',
  async run({ cwd, task, inputs, signal }) {
    await prepareWorkspace({ cwd, task, report: inputs.inspect, signal });
    return 'Workspace prepared.';
  },
}
```

`WorkflowCallback` receives a read-only `CallbackContext`: the selected absolute directory (`cwd`, by default the original run directory), the original `task`, verified Markdown reports from direct dependencies keyed by node ID (`inputs`), and an `AbortSignal`. Pi does not change its process working directory; use `cwd` to resolve relative paths and as the working directory for any subprocess you start. Return a nonblank Markdown string or `{ report, cwd }` to publish a directory, synchronously or as a promise. A throw, rejection, or invalid report fails the attempt. The attempt saves the task and dependency reports in `input.md` and the returned report in `output.md`, without creating a worker session, PID, or logs.

Callbacks run once per scheduled attempt, after dependencies and any launch approval. **Launch approval allows trusted TypeScript to run in-process.** The agent worker sandbox and per-command permission prompts do not apply. Use asynchronous I/O and await all work you start; synchronous work blocks Pi's event loop. Honor `signal` and handle subprocess cancellation and cleanup yourself. The workflow supervisor does not track callback subprocesses, and an uncooperative callback can delay shutdown.

The saved graph contains a callback reference, not code. At launch Pi checks the workflow entry file's SHA-256 against the saved hash before importing it. This detects ordinary edits, not edits racing with import, changes to imported modules, or changes to external tools. If the file moved, was deleted, or changed, restore the original or start a new run with the new definition. Status views do not need the definition.

### Session handoff

Use `sessionFrom` to continue an upstream agent’s conversation, including tool calls and results, while giving the checker a fresh session:

```ts
{ id: "implement-1", instruction: { prompt: "Implement the task." } },
{ id: "check-1", dependsOn: ["implement-1"], instruction: { prompt: "Identify unfinished requirements." } },
{
  id: "implement-2",
  dependsOn: ["check-1"],
  sessionFrom: "implement-1",
  instruction: { prompt: "Address the checker’s findings." },
},
```

Both nodes must be agents connected by a direct or transitive dependency. Each attempt forks the source’s successful Pi session without changing it. The new node uses its own settings and working directory. Only direct dependencies contribute Markdown to the new prompt, so here the implementor receives the checker’s report without repeating its own. Forking does not reset context usage; normal Pi compaction applies.

### Directory handoff

A trusted callback can create or select a directory and return `{ report, cwd }`. The `report` is the only text used in `output.md`, report gates, and downstream inputs. The `cwd` must be an absolute path to an existing directory and is saved only if the callback succeeds.

For example, save this as `worktree.ts` and start it from the source repository:

```ts
import { execFile } from 'node:child_process';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

const exec = promisify(execFile);

export default {
  name: 'worktree',
  nodes: [
    {
      id: 'create-worktree',
      async run({ cwd, signal }) {
        const worktree = join(await mkdtemp(join(tmpdir(), 'wf-')), 'worktree');
        await exec('git', ['worktree', 'add', '--detach', worktree, 'HEAD'], { cwd, signal });
        return { report: 'Worktree ready.', cwd: worktree };
      },
    },
    {
      id: 'implement',
      dependsOn: ['create-worktree'],
      cwdFrom: 'create-worktree',
      approval: 'manual',
      instruction: { prompt: 'Implement the task in this worktree.' },
    },
  ],
};
```

An agent or callback can opt in with `cwdFrom`, which must name a direct callback dependency. Each consumer must declare both fields; nothing inherits the directory implicitly. Other nodes use the original run directory, regardless of any path in a report or a shell `cd`. Pi does not clean up worktrees.

The handoff survives pause and resume without rerunning a successful producer. Pi rechecks the saved path before each dispatch. If the directory was removed, restore it at the same path before retrying the consumer, or start a new run. The path is not a filesystem snapshot or a guarantee of identity.

## Gates and recovery

A node can set `requiredFirstLine` to an exact verdict such as `PASS`. If its report starts with anything else, the attempt fails and dependents do not run. The report is saved in `output.md` for inspection; after addressing the blocker, retry the gate. This checks the reported verdict, not the underlying build or test process independently.

For routing, set `verdicts` instead, for example `{ DONE: 'ok', REVISE: 'ok', BLOCKED: 'incomplete' }`. Keys are exact uppercase first-line tokens (letters, digits, `_` and `-`, starting with a letter). Undeclared tokens fail the step. A declared token commits the report as a successful step; `incomplete` means the run ends `incomplete` if all steps otherwise succeeded or were skipped. On a dependent node, `when: { source: 'judge', verdict: 'REVISE' }` requires that verdict from the named direct dependency. A different valid verdict skips the node, and a skipped dependency skips any node that requires it. A failed dependency still blocks work rather than acting as a verdict. Use [`unrollRounds`](rounds.ts) to generate round-scoped IDs and refer to the previous round while building a finite DAG; see [`software-factory.ts`](../../workflows/software-factory.ts).

`manual` gates (or all nodes with `--approve-each`) show a batch of ready nodes and dependency paths, with agent settings or a local TypeScript label, plus the selected directory (or “unavailable” if the producer did not publish one). Approve authorizes the displayed attempts; dismiss/remain paused launches none of them. With no UI a gate pauses. Resume reoffers undecided gates; already-approved, not-yet-started attempts retain their approval. Cancel or shutdown invalidates an outstanding dialog.

### Worker sandbox approvals

Launch approval does **not** authorize sandbox escalation. A sandboxed worker can request `bash({ unsandboxed: true, ... })` or `bash({ network: true, ... })`; pi-bwubblewap's per-command approval is forwarded through RPC to the parent session. The parent shows the workflow, run, step, attempt, working directory and full request. In the terminal, page through long commands with `PgUp`/`PgDn` or `Home`/`End`, then choose an option with the arrows and `Enter`. The default is dismissal; `Esc` denies. Allowing one request does not disable sandboxing or approve later commands. Existing sandbox-policy allowlists still apply.

Worker approval dialogs and launch gates are serialized; an approval closes the workflow browser rather than stacking over it. No parent UI, a UI error, dismissal or request timeout cancels the request. Pause dismisses pending requests; cancel, shutdown, or worker exit invalidates outstanding approvals, and late answers cannot grant access. A denied command is not run; the worker receives the sandbox's denial and can continue or report a blocker. Resume/retry does not replay a previous permission grant.

The bridge supports extension `select` and `confirm` dialogs (including sandbox approvals); `input` and `editor` requests are cancelled. Worker notifications and extension status updates remain in the transcript and are not mirrored into the parent UI. Workflow activity previews summarize worker events independently of the approval bridge.

Run data is private to your account under `<agentDir>/workflow-runs/<run-id>/`. `state.json` contains the versioned graph/settings, task, statuses and attempts. A dispatched attempt writes `<node>/attempt-N/input.md`; valid nonblank text is saved in `output.md` even when a report gate rejects it. Only checkpointed success makes that report available to dependents. A checked handoff fails if a committed report is missing or edited. A failed branch blocks its dependents, not independent siblings.

Agent attempts also write `events.jsonl`, `stderr.log`, Pi `sessions/`, and a bounded `activity.json` snapshot at most once a second and on exit. Activity is diagnostic only. The event log includes worker UI requests and parent decisions as `workflow_ui_response` records.

Resume uses the saved graph and does not replay successes, failures, or interrupted attempts. Retry a failed or interrupted node explicitly; this creates a fresh attempt and requires fresh approval if gated. A crash or cancellation can leave side effects before success is checkpointed. Inspect those effects before retrying; make setup safe to repeat. Even awaited callback subprocesses can survive an abrupt Pi exit, so check for and stop survivors before retrying.

Requires Linux `/proc` and util-linux `flock`; agent nodes also require `node` and `pi` on PATH. The runtime locks each run and records PID/start time. For agent workers, a supervisor holds ownership during cleanup and watches a liveness pipe; termination escalates from TERM to KILL for the worker process group. Do not delete lock files to take over a live run, or deliberately detach tools from the worker group. Inspect and stop any remaining workers before recovery. Transcripts, inputs and outputs may contain sensitive project data. Nothing is automatically pruned: remove the entire run directory manually **only after it has stopped**.

Tests: `node --test pi/tests/*.test.mjs` (Node 24+, no credentials required).
