import assert from "node:assert/strict";
import test, { after } from "node:test";
import {
  mkdtempSync,
  mkdirSync,
  rmSync,
  writeFileSync,
  existsSync,
  readdirSync,
} from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse } from "../extensions/workflow/commands.ts";
import bootstrap from "../extensions/workflow/child-bootstrap.ts";
import { loadState } from "../extensions/workflow/state.ts";
const dir = mkdtempSync(join(tmpdir(), "wf-extension-"));
after(() => rmSync(dir, { recursive: true, force: true }));
const h = registerHooks({
  resolve(id, c, next) {
    return id === "@earendil-works/pi-coding-agent"
      ? {
          url: `data:text/javascript,export const getAgentDir=()=>${JSON.stringify(dir)}`,
          shortCircuit: true,
        }
      : next(id, c);
  },
});
const { default: extension } = await import("../extensions/workflow/index.ts");
h.deregister();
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
test("registration, scaffold diagnostic, no-UI gating and session replacement", async (t) => {
  const prev = process.env.PI_WORKFLOW_CHILD;
  delete process.env.PI_WORKFLOW_CHILD;
  t.after(() => {
    if (prev === undefined) delete process.env.PI_WORKFLOW_CHILD;
    else process.env.PI_WORKFLOW_CHILD = prev;
  });
  const events = {},
    commands = {},
    messages = [];
  extension({
    on: (k, v) => (events[k] = v),
    registerCommand: (k, v) => (commands[k] = v),
    getActiveTools: () => ["read"],
    getThinkingLevel: () => "low",
  });
  assert.deepEqual(Object.keys(commands), ["wf"]);
  const ctx = {
    model: { provider: "p", id: "m" },
    hasUI: false,
    cwd: dir,
    getSystemPromptOptions: () => ({ skills: [] }),
    ui: { notify: (m) => messages.push(m), setStatus() {} },
  };
  const cmd = (s) => commands.wf.handler(s, ctx);
  mkdirSync(join(dir, "workflows"));
  writeFileSync(
    join(dir, "workflows/demo.ts"),
    'export default {name:"demo",nodes:[{id:"a",instruction:{unresolved:"fill this in"}}]}',
  );
  await cmd("");
  assert.match(messages.at(-1), /a: fill this in/);
  await cmd("run demo -- task");
  assert(!existsSync(join(dir, "workflow-runs")));
  writeFileSync(
    join(dir, "workflows/demo.ts"),
    'export default {name:"demo",nodes:[{id:"a",instruction:{prompt:"go"}}]}',
  );
  await cmd("run demo --approve-each -- task");
  const [id] = readdirSync(join(dir, "workflow-runs"));
  const s = loadState(join(dir, "workflow-runs", id));
  assert.equal(s.status, "paused");
  assert.deepEqual(s.graph.nodes[0].tools, ["read"]);
  assert.equal(s.nodes.a.status, "awaiting-approval");
  await cmd("cancel " + id);
  await cmd("resume " + id);
  assert.match(messages.at(-1), /terminal/);
  await events.session_shutdown();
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
