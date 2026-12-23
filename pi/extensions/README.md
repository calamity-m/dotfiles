# Pi user extensions

`mise dot apply` symlinks this directory to `~/.pi/agent/extensions/`, making
these extensions available in every project. Run `/reload` after changes.

## Extensions

- `session-sidebar/`: `/sidebar` toggles a 28-column session summary on the right.
  Hidden by default, it remembers your choice across sessions, reloads and
  restarts via `session-sidebar.enabled` in Pi's agent directory. Below 108
  columns it hides temporarily without changing your preference.
- `session-name.ts`: run `/session-name-model` to pick a model, or pass
  `provider/model-id` directly. Choosing a model enables automatic naming;
  `/session-name-model off` disables it. Changes take effect immediately and
  persist in `~/.pi/agent/session-name.json`. On the fifth assistant
  turn (including tool calls) of an unnamed branch, Pi sends up to 6,000
  characters of user and assistant text to that model for a title. This is a
  separate, potentially billable request. Disabled by default.
- `session-resets.ts`: `/clear` and `/clean` start a new session, like `/new`.
- `claude-skill-compatibility.ts`: loads `.claude/skills/` from Pi's working
  directory in trusted projects, at startup and on `/reload`.
- `nested-context.ts`: loads nested instruction files when Pi reads a file
  within its working directory. In each directory, the first readable file wins:
  `AGENTS.md`, `AGENTS.MD`, `CLAUDE.md`, then `CLAUDE.MD`. Files load outermost
  first, without duplicates. Like Pi's native context, this is not gated by
  project trust—only use instruction files you trust.
- [`workflow/`](workflow/README.md): `/wf` runs personal TypeScript DAGs in isolated Pi sessions, with explicit handoffs, approval gates and durable resume. Definitions live in `pi/workflows/`.
- `autoformatter/`: runs a formatter after successful `write` and `edit` calls.
  Formatter failures are reported without failing the edit. Bash changes do not
  trigger formatting.

## Session sidebar

- **Context** shows Pi's estimated tokens used, the model's window and the space
  left. The percentage changes to warning at 75% and error at 90%. The coloured
  bar and matching legend break down the active context after compaction and
  edits: system prompt and tool definitions, user and assistant messages, tool
  calls, results (including shell output), thinking, and other content such as
  summaries. Pi estimates each category (`~`); excess estimates scale down to
  the reported total, and unattributed tokens count as Other. Small categories
  may only appear in the legend. Usage may be unknown after compaction until
  the next response.
- **Cache** shows the share of input tokens reused across the active branch:
  cache reads divided by reads, writes and uncached input. **Last** shows the
  latest request with reported input. **Recent →** plots up to 16 such requests,
  oldest to newest (`·` means zero hits; taller blocks mean more reuse).
- **Session** shows the short session ID and turn number on the active branch.
  Each assistant response counts as one turn, including tool-call turns and
  history retained across compaction. **Name** appears when set with `/name`.
  **Parent** shows the source session's short ID for forks or clones, falling
  back to the file name for nonstandard session paths.

The sidebar also shows model, profile, thinking level and Git status.
Profile comes from the `active` entry in
`pi-profiles.json` in Pi's agent directory, not from the model or directory name.
Unavailable values show `—`. Git refreshes on toggle, turns and session/model
changes, not continuously.

Pi 1.10 has no dedicated sidebar API. In fullscreen mode the extension wraps
Pi's internal chat layout in an `HStack`; in regular mode it wraps the renderer
while enabled. These integration points may need updating after Pi upgrades.

Manual check: start Pi at 108 columns or wider, run `/sidebar`, and type a long
draft. Check that the cursor and text wrap left of the sidebar. Resize to 107
columns and back to 108; the draft should remain and the sidebar should return.
Clear the draft and use `/resume` to switch sessions. Check that the stats update,
then run `/sidebar` again and verify the editor uses the full width.

## Autoformatter configuration

No formatters are enabled by default. Add rules to
`~/.pi/agent/autoformatter.json` (or your custom agent directory), or to a trusted
project's `.pi/autoformatter.json`:

```json
{
  "formatters": [
    {
      "id": "ruff-format",
      "languages": ["python"],
      "extensions": [".py", ".pyi"],
      "command": "ruff",
      "args": ["format", "{file}"]
    }
  ]
}
```

- Install the formatter on Pi's `PATH`. Commands run without a shell;
  `{file}` as a standalone argument becomes the absolute file path.
- The first matching rule runs. Trusted project rules take priority over global
  rules and only apply within the project. Only configure commands you trust.
- `languages` is optional. `cwd` defaults to `"project"` (Pi's working directory)
  and can also be an absolute path. `timeoutMs` defaults to `10000`.
- Configuration belongs in `autoformatter.json`, not `settings.json`.
- If Pi edits a formatter configuration with `write` or `edit`, that source is
  disabled until `/reload` or restart. Other configuration changes apply on the
  next successful file mutation.

## Tests

From the repository root, run `node --test pi/tests/*.test.mjs` (Node.js 24+).
No npm dependencies are required.
