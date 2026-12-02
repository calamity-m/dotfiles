import assert from "node:assert/strict";
import test, { after } from "node:test";
import {
  mkdtempSync,
  mkdirSync,
  rmSync,
  writeFileSync,
  existsSync,
  readdirSync,
  utimesSync,
} from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse } from "../extensions/workflow/commands.ts";
import bootstrap from "../extensions/workflow/child-bootstrap.ts";
import { create, loadState, save } from "../extensions/workflow/state.ts";
const dir = mkdtempSync(join(tmpdir(), "wf-extension-"));
after(() => rmSync(dir, { recursive: true, force: true }));
const h = registerHooks({
  resolve(id, c, next) {
    const modules = {
      "@earendil-works/pi-coding-agent": `export const getAgentDir=()=>${JSON.stringify(dir)}; export const getMarkdownTheme=()=>({});`,
      "@earendil-works/pi-tui": 'export class Markdown { constructor(text) { this.text = text; } render() { return this.text.split("\\n"); } invalidate() {} } export const truncateToWidth = (text, width) => text.slice(0, width);',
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
    "list",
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
        const render = () => view.render(120).join("\n");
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
