import assert from "node:assert/strict";
import test, { after } from "node:test";
import {
  mkdtempSync,
  mkdirSync,
  rmSync,
  writeFileSync,
  readFileSync,
  existsSync,
  readdirSync,
  utimesSync,
  symlinkSync,
} from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse } from "../extensions/workflow/commands.ts";
import bootstrap from "../extensions/workflow/child-bootstrap.ts";
import { create, loadState, save } from "../extensions/workflow/state.ts";
import { ActivityTracker } from "../extensions/workflow/activity.ts";
const dir = mkdtempSync(join(tmpdir(), "wf-extension-"));
after(() => rmSync(dir, { recursive: true, force: true }));
const h = registerHooks({
  resolve(id, c, next) {
    const modules = {
      "@earendil-works/pi-coding-agent": `export const getAgentDir=()=>${JSON.stringify(dir)}; export const getMarkdownTheme=()=>({});`,
      "@earendil-works/pi-tui": 'export class Markdown { constructor(text) { this.text = text; } render() { return this.text.split("\\n"); } setText(text) { this.text = text; } invalidate() {} } export class Text extends Markdown {} export const matchesKey = (data, key) => data === key; export const visibleWidth = (text) => text.length; export const truncateToWidth = (text, width) => text.slice(0, width);',
    };
    return Object.hasOwn(modules, id)
      ? { url: `data:text/javascript,${encodeURIComponent(modules[id])}`, shortCircuit: true }
      : next(id, c);
  },
});
after(() => h.deregister());
const { default: extension } = await import("../extensions/workflow/index.ts");
function parentMode(t) {
  const prev = process.env.PI_WORKFLOW_CHILD;
  delete process.env.PI_WORKFLOW_CHILD;
  t.after(() => {
    if (prev === undefined) delete process.env.PI_WORKFLOW_CHILD;
    else process.env.PI_WORKFLOW_CHILD = prev;
  });
}
function renderFramed(view, width) {
  const lines = view.render(width);
  assert.equal(lines[0], `╭${"─".repeat(width - 2)}╮`);
  assert.equal(lines.at(-1), `╰${"─".repeat(width - 2)}╯`);
  for (const line of lines.slice(1, -1)) {
    assert.equal(line.length, width);
    assert(line.startsWith("│ ") && line.endsWith(" │"));
  }
  return lines.slice(1, -1).map((line) => line.slice(2, -2).trimEnd()).join("\n");
}

test("command grammar preserves multiline task and rejects surplus arguments/unsafe IDs", () => {
  assert.deepEqual(parse("run demo --approve-each -- a\n-- second"), {
    op: "run",
    name: "demo",
    each: true,
    task: "a\n-- second",
  });
  for (const args of [
    "run x --",
    "run x task",
    "retry r",
    "resume x y",
    "cancel ../id",
    "run x --yes -- task",
    "pause active",
    "status foo bar",
    "list demo",
  ])
    assert.throws(() => parse(args));
});
test("workflow command registration, scaffold diagnostics, and no-UI gating", async (t) => {
  parentMode(t);
  const events = {},
    commands = {},
    messages = [];
  mkdirSync(join(dir, "workflows"));
  writeFileSync(
    join(dir, "workflows/demo.ts"),
    'export default {name:"demo",nodes:[{id:"a",instruction:{unresolved:"fill this in"}}]}',
  );
  extension({
    on: (k, v) => (events[k] = v),
    registerCommand: (k, v) => (commands[k] = v),
    getActiveTools: () => ["read"],
    getThinkingLevel: () => "low",
  });
  assert.deepEqual(Object.keys(commands), ["wf", "wf:demo"]);
  const ctx = {
    model: { provider: "p", id: "m" },
    hasUI: false,
    cwd: dir,
    getSystemPromptOptions: () => ({ skills: [] }),
    ui: { notify: (m) => messages.push(m), setStatus() {} },
  };
  const cmd = (s) => commands.wf.handler(s, ctx);
  const direct = (s) => commands["wf:demo"].handler(s, ctx);
  await cmd("");
  assert.match(messages.at(-1), /a: fill this in/);
  await direct("  ");
  assert.match(messages.at(-1), /Usage: \/wf:demo TASK/);
  await direct("task");
  assert.match(messages.at(-1), /a: fill this in/);
  const root = join(dir, "workflow-runs");
  assert(!existsSync(root));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(
    join(dir, "workflows/demo.ts"),
    'export default {name:"demo",nodes:[{id:"a",approval:"manual",instruction:{prompt:"go"}}]}',
  );
  const task = "Review the change\n-- keep this line as part of the task";
  await direct(task);
  const [id] = readdirSync(root);
  const s = loadState(join(root, id));
  assert.equal(s.task, task);
  assert.equal(s.status, "paused");
  assert.deepEqual(s.graph.nodes[0].tools, ["read"]);
  assert.equal(s.nodes.a.status, "awaiting-approval");
  await cmd("cancel " + id);
  await cmd("resume " + id);
  assert.match(messages.at(-1), /terminal/);
  writeFileSync(
    join(dir, "workflows/demo.ts"),
    'export default {name:"demo",nodes:[{id:"a",instruction:{prompt:"go"}}]}',
  );
  await cmd("run demo --approve-each -- legacy task");
  const legacyId = readdirSync(root).find((other) => other !== id);
  const legacy = loadState(join(root, legacyId));
  assert.equal(legacy.task, "legacy task");
  assert.equal(legacy.nodes.a.status, "awaiting-approval");
  await events.session_shutdown();
});
function callbackSession(cwd, ui = {}) {
  const events = {}, commands = {}, messages = [];
  extension({
    on: (name, cb) => (events[name] = cb),
    registerCommand: (name, cmd) => (commands[name] = cmd),
    getThinkingLevel: () => "off",
    getActiveTools: () => [],
  });
  const ctx = {
    mode: "tui", hasUI: !!ui.select, cwd,
    getSystemPromptOptions: () => ({ skills: [] }),
    ui: { notify: (msg) => messages.push(msg), setStatus() {}, ...ui },
  };
  return { cmd: (args) => commands.wf.handler(args, ctx), messages, shutdown: events.session_shutdown };
}

async function waitForRun(predicate) {
  for (let i = 0; i < 300; i++) {
    if (predicate()) return;
    await sleep(10);
  }
  assert.fail("Timed out waiting for workflow");
}

test("callback list, approvals, resume and live status do not start extra executions", async (t) => {
  parentMode(t);
  t.mock.timers.enable({ apis: ["setInterval"] });
  const root = join(dir, "workflow-runs");
  mkdirSync(join(dir, "workflows"), { recursive: true });
  const file = join(dir, "workflows/local-status.ts");
  const log = join(dir, "local-status-calls");
  const cwd = mkdtempSync(join(dir, "original-cwd-"));
  const gate = Promise.withResolvers();
  const key = "workflow-test-local-status";
  globalThis[key] = gate.promise;
  t.after(() => { gate.resolve(); delete globalThis[key]; rmSync(file, { force: true }); });
  writeFileSync(file, `
    import { appendFileSync } from "node:fs";
    export default { name: "local-status", nodes: [
      { id: "inspect", run() {
        appendFileSync(${JSON.stringify(log)}, "inspect\\n");
        return "Inspection report";
      } },
      { id: "prepare", approval: "manual", dependsOn: ["inspect"],
        async run({ cwd, task, inputs }) {
          appendFileSync(${JSON.stringify(log)}, "prepare\\n");
          await globalThis[${JSON.stringify(key)}];
          return [cwd, task, inputs.inspect].join("\\n");
        } },
    ] };
  `);
  const first = callbackSession(cwd);
  await first.cmd("list");
  assert.match(first.messages.at(-1), /local-status: 2 nodes/);
  assert(!existsSync(log));
  const old = new Set(existsSync(root) ? readdirSync(root) : []);
  await first.cmd("run local-status -- Prepare workspace");
  const id = readdirSync(root).find((id) => !old.has(id));
  const run = join(root, id), attempt = join(run, "prepare/attempt-1");
  await waitForRun(() => loadState(run).status === "paused");
  assert.equal(loadState(run).nodes.prepare.status, "awaiting-approval");
  await first.cmd("status " + id);
  assert.equal(readFileSync(log, "utf8"), "inspect\n");
  await first.shutdown();

  let approval, draft = "", views = 0;
  const resumed = callbackSession(dir, {
    select: async (title, choices) => {
      if (title.startsWith("Authorize")) {
        approval = title;
        return "approve";
      }
      assert.match(title, /Workflow runs/);
      return choices.find((choice) => choice.includes("local-status"));
    },
    getEditorText: () => draft,
    setEditorText: (text) => { draft = text; },
    custom: async (build) => {
      let result;
      const view = build({ terminal: { rows: 20 }, requestRender() {} }, { fg: (_, text) => text },
        { matches: (data, binding) => binding === `tui.select.${data}` }, (value) => { result = value; });
      const render = () => renderFramed(view, 150);
      assert.match(render(), /Running local TypeScript/);
      assert.doesNotMatch(render(), /worker|Logs:|Status: running/i);
      if (views++ === 0) {
        view.handleInput("down");
        view.handleInput("confirm");
        assert.deepEqual(result.value, { step: "prepare" });
      } else {
        gate.resolve();
        await waitForRun(() => loadState(run).status === "succeeded");
        t.mock.timers.tick(1000);
        assert.match(render(), /Inspection report/);
        view.handleInput("i");
      }
      return result;
    },
  });
  await resumed.cmd("resume " + id);
  await waitForRun(() => readFileSync(log, "utf8").includes("prepare\n"));
  assert.match(approval, /prepare: local TypeScript/);
  assert(approval.includes(cwd));
  assert(approval.includes(join(run, "inspect/attempt-1/output.md")));
  assert.doesNotMatch(approval, /tools \[/);
  await resumed.cmd("status " + id);
  assert.match(resumed.messages.at(-1), /prepare: running[\s\S]*Running local TypeScript/);
  assert.doesNotMatch(resumed.messages.at(-1), /worker|Logs:|activity\.json/i);
  assert.deepEqual(readdirSync(attempt), ["input.md"]);
  await resumed.cmd("status");
  assert.equal(views, 2);
  assert.equal(draft, `## Workflow report: local-status / prepare\n\n${cwd}\nPrepare workspace\nInspection report`);
  assert.equal(readFileSync(log, "utf8"), "inspect\nprepare\n");
  const state = loadState(run);
  assert.equal(state.status, "succeeded");
  assert.equal(state.nodes.inspect.attempts.length, 1);
  assert.equal(state.nodes.prepare.attempts[0].approved, true);
  assert.equal(state.nodes.prepare.attempts[0].worker, undefined);
  assert.deepEqual(readdirSync(attempt).sort(), ["input.md", "output.md"]);
  await resumed.shutdown();
});

test("launch approvals show handed-off, original, and unavailable directories", async (t) => {
  parentMode(t);
  const root = join(dir, "workflow-runs");
  const defs = join(dir, "workflows");
  mkdirSync(defs, { recursive: true });
  const file = join(defs, "cwd-approval.ts");
  const original = mkdtempSync(join(dir, "original-"));
  const worktree = mkdtempSync(join(dir, "handoff-"));
  t.after(() => rmSync(file, { force: true }));
  writeFileSync(file, `
    export default { name: "cwd-approval", nodes: [
      { id: "producer", run: () => ({ report: "ready", cwd: ${JSON.stringify(worktree)} }) },
      { id: "legacy", run: () => ${JSON.stringify(worktree)} },
      { id: "local", dependsOn: ["producer", "legacy"], cwdFrom: "producer",
        approval: "manual", run: () => "local" },
      { id: "agent", dependsOn: ["producer", "legacy"], cwdFrom: "producer",
        approval: "manual", model: "p/m", instruction: { prompt: "go" } },
      { id: "default", dependsOn: ["producer", "legacy"], approval: "manual", run: () => "default" },
      { id: "missing", dependsOn: ["producer", "legacy"], cwdFrom: "legacy",
        approval: "manual", run: () => "missing" },
    ] };
  `);
  let approval;
  const session = callbackSession(original, {
    select: async (title) => {
      approval = title;
      return "remain paused";
    },
  });
  t.after(session.shutdown);
  const old = new Set(existsSync(root) ? readdirSync(root) : []);
  await session.cmd("run cwd-approval -- test cwd display");
  const id = readdirSync(root).find((id) => !old.has(id));
  await waitForRun(() => loadState(join(root, id)).status === "paused");
  const lines = approval.split("\n");
  assert(lines.includes(`local: local TypeScript · cwd ${worktree}`));
  assert(lines.includes(`agent: p/m, off, tools [] · cwd ${worktree}`));
  assert(lines.includes(`default: local TypeScript · cwd ${original}`));
  assert(lines.includes("missing: local TypeScript · cwd unavailable (from legacy)"));
});

test("callback launch denial and missing or changed definitions do not execute TypeScript", async (t) => {
  parentMode(t);
  const root = join(dir, "workflow-runs");
  mkdirSync(join(dir, "workflows"), { recursive: true });
  const file = join(dir, "workflows/local-drift.ts");
  const log = join(dir, "local-drift-calls");
  t.after(() => rmSync(file, { force: true }));
  const source = `
    import { appendFileSync } from "node:fs";
    export default { name: "local-drift", nodes: [
      { id: "prepare", run() { appendFileSync(${JSON.stringify(log)}, "called"); return "ok"; } },
    ] };
  `;
  for (const action of ["cancel", "changed", "missing"]) {
    writeFileSync(file, source);
    const first = callbackSession(dir);
    const old = new Set(existsSync(root) ? readdirSync(root) : []);
    await first.cmd("run local-drift --approve-each -- task");
    const id = readdirSync(root).find((id) => !old.has(id));
    const run = join(root, id);
    assert.equal(loadState(run).nodes.prepare.status, "awaiting-approval");
    await first.shutdown();
    if (action === "changed") {
      writeFileSync(file, 'throw Error("imported changed definition");');
    } else if (action === "missing") {
      rmSync(file);
    }
    const resumed = callbackSession(dir, {
      select: async () => action === "cancel" ? "cancel" : "approve",
    });
    await resumed.cmd("status " + id);
    assert.match(resumed.messages.at(-1), /prepare: awaiting-approval/);
    await resumed.cmd("resume " + id);
    await waitForRun(() => ["blocked", "cancelled"].includes(loadState(run).status));
    assert(!existsSync(log));
    const record = loadState(run).nodes.prepare;
    if (action === "cancel") {
      assert.equal(record.status, "cancelled");
      assert.equal(record.attempts[0].decision, "cancel");
      assert(!existsSync(join(run, "prepare")));
    } else {
      assert.equal(record.status, "failed");
      const diagnostic = record.attempts[0].error;
      assert.match(diagnostic, action === "changed" ? /Workflow definition changed/ : /Unknown workflow/);
      assert.match(diagnostic, /start a new run/);
      assert.doesNotMatch(diagnostic, /imported changed definition/);
      writeFileSync(file, source);
      await resumed.cmd(`retry ${id} prepare`);
      await waitForRun(() => loadState(run).status === "succeeded");
      assert.equal(readFileSync(log, "utf8"), "called");
      rmSync(log);
    }
    await resumed.shutdown();
  }
});

test("live run details preserve selection, preview a failed verdict, and offer a gated retry", async (t) => {
  parentMode(t);
  t.mock.timers.enable({ apis: ["setInterval"] });
  const root = join(dir, "workflow-runs");
  const defaults = { model: "p/m", thinking: "low", tools: [], instruction: { prompt: "go" } };
  const graph = { name: "picker-review", maxConcurrency: 1, nodes: [
    { ...defaults, id: "precursor", dependsOn: [], approval: "manual" },
    { ...defaults, id: "details", dependsOn: ["precursor"], approval: "auto" },
  ] };
  const old = create(root, graph, "Older review", dir, false);
  utimesSync(join(root, old, "state.json"), 1, 1);
  const id = create(root, graph, "Investigate\nthis change", dir, false);
  const run = join(root, id);
  const state = loadState(run);
  state.status = "blocked";
  state.nodes.precursor = { status: "failed", attempts: [{ number: 1, error: "Old attempt" }, { number: 2, error: "Expected PASS" }] };
  save(run, state);
  const attempt = join(run, "precursor/attempt-2");
  mkdirSync(attempt, { recursive: true });
  writeFileSync(join(attempt, "output.md"), "FAIL\n\nThe latest finding.\x1b[31m");
  mkdirSync(join(root, "missing-state"));

  const commands = {}, events = {}, messages = [];
  extension({
    on: (name, cb) => (events[name] = cb),
    registerCommand: (name, cmd) => (commands[name] = cmd),
    getThinkingLevel: () => "low",
    getActiveTools: () => [],
  });
  let dialog = 0, redraws = 0, draft = "Fix the finding below.";
  const tui = { terminal: { rows: 20 }, requestRender: () => redraws++ };
  const theme = { fg: (_, text) => text };
  const keys = { matches: (data, binding) => binding === `tui.select.${data}` };
  const ctx = {
    mode: "tui", hasUI: true, cwd: dir,
    ui: {
      notify: (msg) => messages.push(msg),
      setStatus() {},
      select: async (title, choices) => {
        dialog++;
        assert.match(title, /Workflow runs/);
        assert.match(choices[0], /picker-review · blocked · Investigate this change/);
        assert.equal(choices.filter((choice) => choice.includes("Older review")).length, 1);
        assert(!choices.join("\n").includes(id));
        return choices[0];
      },
      custom: async (build) => {
        let result, closed = false;
        const view = build(tui, theme, keys, (value) => {
          closed = true;
          result = value;
        });
        const render = () => renderFramed(view, 120);
        if (render().includes("Live ·")) {
          assert.match(render(), /details: pending \(waiting for precursor\)/);
          assert.match(render(), /› precursor: failed/);
          assert.match(render(), /Retry precursor/);
          const running = loadState(run);
          running.status = "active";
          running.nodes.precursor.status = "running";
          save(run, running);
          const before = redraws;
          t.mock.timers.tick(1_000);
          assert.equal(redraws, before + 1);
          assert.match(render(), /picker-review · active/);
          assert.match(render(), /› precursor: running/);
          assert(!render().includes("Retry precursor"));
          save(run, state);
          t.mock.timers.tick(1_000);
          view.handleInput("down");
          view.handleInput("down");
          assert.match(render(), /› Retry precursor/);
          save(run, running);
          view.handleInput("confirm"); // Retry disappeared before the next tick.
          assert.equal(closed, false);
          save(run, state);
          t.mock.timers.tick(1_000);
          view.handleInput("down");
          view.handleInput("confirm");
          assert.deepEqual(result.value, { step: "precursor" });
        } else {
          assert.match(render(), /Expected PASS\n\nFAIL\n\nThe latest finding\./);
          assert(!render().includes("\x1b"));
          assert(!render().includes("Old attempt"));
          view.handleInput("i");
        }
        return result;
      },
      getEditorText: () => draft,
      setEditorText: (text) => (draft = text),
    },
  };
  await commands.wf.handler("status", ctx);
  assert.equal(dialog, 1);
  const afterClose = redraws;
  t.mock.timers.tick(2_000);
  assert.equal(redraws, afterClose, "detail view stopped its refresh timer");
  assert.equal(draft, "Fix the finding below.\n\n## Workflow report: picker-review / precursor\n\nExpected PASS\n\nFAIL\n\nThe latest finding.");
  assert.deepEqual(messages, []);
  await commands.wf.handler("status " + id, ctx);
  assert.match(messages.at(-1), /picker-review\): blocked/);
  assert.equal(dialog, 1);

  let gateOffered = false;
  ctx.ui.select = async (title, choices) => {
    if (title.startsWith("Workflow runs")) return choices[0];
    if (title.startsWith("Authorize")) {
      gateOffered = true;
      return "remain paused";
    }
    assert.fail(`Unexpected dialog: ${title}`);
  };
  ctx.ui.custom = async (build) => {
    let result;
    const view = build(tui, theme, keys, (value) => (result = value));
    view.handleInput("down");
    view.handleInput("down");
    view.handleInput("confirm");
    return result;
  };
  await commands.wf.handler("status", ctx);
  await new Promise(setImmediate);
  const retried = loadState(run);
  assert(gateOffered);
  assert.equal(retried.status, "paused");
  assert.deepEqual(retried.nodes.precursor.attempts.at(-1), { number: 3, decision: "pause" });

  let openSignal;
  ctx.ui.select = (_title, choices, { signal }) => {
    assert.match(choices[0], /paused \(this session\)/);
    openSignal = signal;
    return new Promise((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
  };
  const browsing = commands.wf.handler("status", ctx);
  await events.session_shutdown();
  await browsing;
  assert(openSignal.aborted);
});

test("running steps expose elapsed time and commands, live errors and the eventual report", async (t) => {
  parentMode(t);
  t.mock.timers.enable({ apis: ["setInterval"] });
  const root = join(dir, "workflow-runs");
  const graph = { name: "live-implementation", maxConcurrency: 1, nodes: [
    { id: "implement", dependsOn: [], instruction: { prompt: "go" }, model: "p/m", thinking: "low", tools: ["bash"] },
  ] };
  const id = create(root, graph, "Make progress visible", dir, false);
  const run = join(root, id), attempt = join(run, "implement/attempt-1");
  mkdirSync(attempt, { recursive: true });
  const state = loadState(run);
  state.nodes.implement = { status: "running", attempts: [{ number: 1 }] };
  save(run, state);
  const tracker = new ActivityTracker(Date.now() - 125000);
  tracker.record({ type: "tool_execution_start", toolCallId: "check", toolName: "bash", args: { command: "npm test" } }, Date.now() - 10000);
  const snapshot = () => writeFileSync(join(attempt, "activity.json"), JSON.stringify(tracker.value));
  snapshot();
  const commands = {}, messages = [];
  extension({ on() {}, registerCommand: (name, cmd) => (commands[name] = cmd), getThinkingLevel: () => "low", getActiveTools: () => [] });
  let dialog = 0, redraws = 0, draft = "";
  const ctx = { mode: "tui", hasUI: true, cwd: dir, ui: {
    notify: (msg) => messages.push(msg),
    select: async (_, choices) => choices.find((choice) => choice.includes("live-implementation")),
    getEditorText: () => draft, setEditorText: (text) => { draft = text; },
    custom: async (build) => {
      let result;
      const view = build({ terminal: { rows: 35 }, requestRender: () => redraws++ }, { fg: (_, text) => text },
        { matches: (data, binding) => binding === `tui.select.${data}` }, (value) => { result = value; });
      const render = () => renderFramed(view, 150);
      if (dialog++ === 0) {
        assert.match(render(), /implement: running · 2m \d+s elapsed · bash: npm test/);
        view.handleInput("confirm");
      } else {
        assert.match(render(), /Status: running/);
        assert.match(render(), /Tool: bash: npm test/);
        assert.match(render(), /last event \d+s ago/);
        tracker.record({ type: "tool_execution_end", toolCallId: "check", toolName: "bash", isError: true,
          result: { content: [{ type: "text", text: "sandbox escalation denied; command was not executed" }] } }, Date.now());
        snapshot();
        t.mock.timers.tick(1000);
        assert.match(render(), /ERROR bash: npm test — sandbox escalation denied/);
        assert(!render().includes("Tool: bash"));
        writeFileSync(join(attempt, "output.md"), "Completed with a verification limitation.");
        state.status = "succeeded";
        state.nodes.implement.status = "succeeded";
        save(run, state);
        t.mock.timers.tick(1000);
        assert.match(render(), /Status: succeeded/);
        assert.match(render(), /Completed with a verification limitation/);
        view.handleInput("i");
      }
      return result;
    },
  } };
  await commands.wf.handler("status " + id, ctx);
  assert.match(messages.at(-1), /bash: npm test · last event/);
  assert.match(messages.at(-1), /2m \d+s elapsed/);
  assert(messages.at(-1).includes(attempt));
  await commands.wf.handler("status", ctx);
  assert.equal(dialog, 2);
  assert.match(draft, /Workflow report: live-implementation \/ implement/);
  assert.match(draft, /Completed with a verification limitation/);
  const before = redraws;
  t.mock.timers.tick(5000);
  assert.equal(redraws, before, "both live views dispose their timers");
});

test("live report cancellation stops refreshes even when the step remains running", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const { previewReport } = await import("../extensions/workflow/report-view.ts");
  assert.equal(await previewReport({}, "implement", () => assert.fail("Aborted preview opened"), AbortSignal.abort()), false);
  const ctl = new AbortController();
  let reads = 0, redraws = 0;
  const ctx = { ui: { custom: (build) => new Promise((resolve) => {
    const view = build({ terminal: { rows: 15 }, requestRender: () => redraws++ }, { fg: (_, text) => text }, {}, resolve);
    assert.match(view.render(100).join("\n"), /Live · 1s/);
    t.mock.timers.tick(1000);
    ctl.abort();
  }) } };
  assert.equal(await previewReport(ctx, "implement", () => `Update ${++reads}`, ctl.signal), false);
  const before = { reads, redraws };
  t.mock.timers.tick(5000);
  assert.deepEqual({ reads, redraws }, before);
});

test("parent routes worker approval without stacking dialogs and cancels it on pause/cancel/shutdown", async (t) => {
  parentMode(t);
  const bin = join(dir, "bin");
  mkdirSync(bin);
  symlinkSync(new URL("./fixtures/workflow/fake-pi.mjs", import.meta.url).pathname, join(bin, "pi"));
  const originalPath = process.env.PATH;
  process.env.PATH = bin + ":" + originalPath;
  t.after(() => { process.env.PATH = originalPath; });
  const root = join(dir, "workflow-runs");
  const wait = async (predicate) => {
    for (let i = 0; i < 300; i++) {
      if (predicate()) return;
      await sleep(10);
    }
    assert.fail("Timed out waiting for workflow");
  };
  for (const action of ["allow", "deny", "pause", "cancel", "shutdown", "headless"]) {
    writeFileSync(join(dir, "workflows/approval-test.ts"), `export default {name:"approval-test",nodes:[{id:"implement",instruction:{prompt:"approval"}}]}`);
    const commands = {}, events = {}, messages = [];
    extension({
      on: (name, cb) => (events[name] = cb),
      registerCommand: (name, cmd) => (commands[name] = cmd),
      getThinkingLevel: () => "off", getActiveTools: () => [],
    });
    let view, finish, shown = false;
    const ctx = { model: { provider: "p", id: "m" }, hasUI: action !== "headless", mode: "tui", cwd: dir,
      getSystemPromptOptions: () => ({ skills: [] }),
      ui: { notify: (msg) => messages.push(msg), setStatus() {},
        custom: (build) => new Promise((resolve) => {
          finish = resolve;
          view = build({ terminal: { rows: 25 }, requestRender() {} }, { fg: (_, text) => text },
            { matches: (data, binding) => binding === `tui.select.${data}` }, resolve);
          shown = true;
        }),
      },
    };
    const old = new Set(readdirSync(root));
    await commands.wf.handler("run approval-test -- task", ctx);
    const id = readdirSync(root).find((id) => !old.has(id));
    assert(id, messages.join("\n"));
    const run = join(root, id), attempt = join(run, "implement/attempt-1");
    if (action !== "headless") {
      await wait(() => shown);
      assert.match(view.render(150).join("\n"), /Workflow approval-test .* implement \/ attempt-1/);
      await commands.wf.handler("status", ctx);
      assert.match(messages.at(-1), /workflow dialog is already open/);
      if (action === "allow") {
        view.handleInput("down"); view.handleInput("down"); view.handleInput("confirm");
      } else if (action === "deny") view.handleInput("cancel");
      else if (action === "shutdown") await events.session_shutdown();
      else await commands.wf.handler(action, ctx);
    }
    await wait(() => loadState(run).nodes.implement.status !== "running");
    const state = loadState(run);
    assert.equal(existsSync(join(dir, "executed")), action === "allow");
    if (action === "allow") rmSync(join(dir, "executed"));
    // A late UI completion after cancellation must never grant permission.
    if (["pause", "cancel", "shutdown"].includes(action)) finish?.(1);
    if (["allow", "deny", "headless", "pause"].includes(action))
      assert.equal(state.nodes.implement.status, "succeeded");
    else assert(["cancelled", "interrupted"].includes(state.nodes.implement.status));
    assert(existsSync(join(attempt, "events.jsonl")));
    await events.session_shutdown();
  }
});

test("declining a launch gate cancels worker approvals queued behind it", async (t) => {
  parentMode(t);
  const bin = mkdtempSync(join(dir, "batch-bin-"));
  symlinkSync(new URL("./fixtures/workflow/fake-pi.mjs", import.meta.url).pathname, join(bin, "pi"));
  const originalPath = process.env.PATH;
  process.env.PATH = bin + ":" + originalPath;
  t.after(() => { process.env.PATH = originalPath; });
  const root = join(dir, "workflow-runs");
  mkdirSync(root, { recursive: true });
  writeFileSync(join(dir, "workflows/batch-test.ts"), `export default {name:"batch-test",maxConcurrency:2,nodes:[
    {id:"implement",instruction:{prompt:"approval"}},
    {id:"gate",approval:"manual",instruction:{prompt:"go"}}
  ]}`);
  const wait = async (predicate) => {
    for (let i = 0; i < 300; i++) {
      if (predicate()) return;
      await sleep(10);
    }
    assert.fail("Timed out waiting for workflow");
  };
  for (const decision of ["remain paused", "cancel", "approve"]) {
    const commands = {}, events = {};
    extension({ on: (name, cb) => (events[name] = cb), registerCommand: (name, cmd) => (commands[name] = cmd),
      getThinkingLevel: () => "off", getActiveTools: () => [] });
    let answerGate, workerDialogs = 0;
    const ctx = { model: { provider: "p", id: "m" }, hasUI: true, mode: "tui", cwd: dir,
      getSystemPromptOptions: () => ({ skills: [] }), ui: {
        notify() {}, setStatus() {},
        select: (_, __, { signal }) => new Promise((resolve) => {
          answerGate = resolve;
          signal.addEventListener("abort", () => resolve(undefined), { once: true });
        }),
        custom: async (build) => {
          workerDialogs++;
          let result;
          const view = build({ terminal: { rows: 25 }, requestRender() {} }, { fg: (_, text) => text },
            { matches: (data, binding) => binding === `tui.select.${data}` }, (answer) => { result = answer; });
          view.handleInput("down"); view.handleInput("down"); view.handleInput("confirm");
          return result;
        },
      },
    };
    const old = new Set(readdirSync(root));
    await commands.wf.handler("run batch-test -- task", ctx);
    const run = join(root, readdirSync(root).find((id) => !old.has(id)));
    const log = join(run, "implement/attempt-1/events.jsonl");
    await wait(() => answerGate && existsSync(log) && readFileSync(log, "utf8").includes('"method":"select"'));
    assert.equal(workerDialogs, 0, "Worker approval did not overlap the launch gate");
    answerGate(decision);
    await wait(() => loadState(run).nodes.implement.status !== "running");
    assert.equal(workerDialogs, decision === "approve" ? 1 : 0);
    assert.equal(existsSync(join(dir, "executed")), decision === "approve");
    if (decision === "approve") rmSync(join(dir, "executed"));
    if (decision === "remain paused") assert.equal(loadState(run).nodes.gate.attempts[0].decision, "pause");
    if (decision === "cancel") assert.equal(loadState(run).nodes.gate.attempts[0].decision, "cancel");
    await events.session_shutdown();
  }
});

test("marked child cannot register /wf; bootstrap rejects unavailable parent-only tool", async (t) => {
  const prev = process.env.PI_WORKFLOW_CHILD,
    settings = process.env.PI_WORKFLOW_SETTINGS;
  t.after(() => {
    for (const [key, val] of [
      ["PI_WORKFLOW_CHILD", prev],
      ["PI_WORKFLOW_SETTINGS", settings],
    ])
      if (val === undefined) delete process.env[key];
      else process.env[key] = val;
  });
  process.env.PI_WORKFLOW_CHILD = "1";
  extension({});
  process.env.PI_WORKFLOW_SETTINGS = JSON.stringify({ tools: ["parent-only"] });
  const events = {};
  bootstrap({ on: (k, v) => (events[k] = v), getAllTools: () => [] });
  t.mock.method(process, "exit", (code) => {
    throw Error("exit " + code);
  });
  await assert.rejects(events.before_agent_start({}, {}), /exit 78/);
});
