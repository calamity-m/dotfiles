import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Runner } from "../extensions/workflow/runner.ts";
import {
  create,
  identity,
  loadState,
  save,
} from "../extensions/workflow/state.ts";
import { resolve } from "../extensions/workflow/definitions.ts";
const step = () => new Promise((r) => setImmediate(r));
function fixture(t, nodes, each = false, limit = 3, overrides = {}) {
  const root = mkdtempSync(join(tmpdir(), "wf-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const graph = resolve(
    {
      name: "demo",
      maxConcurrency: limit,
      nodes: nodes.map(([id, ...dependsOn]) => ({
        id,
        dependsOn,
        instruction: { prompt: "inspect" },
        ...overrides[id],
      })),
    },
    "demo",
    { model: "p/m", thinking: "off", tools: [] },
    [],
  );
  return join(root, create(root, graph, "TASK", root, each));
}
test("a failed review verdict blocks downstream work until a passing retry", async (t) => {
  const dir = fixture(t, [["gate"], ["review", "gate"]], false, 1, { gate: { requiredFirstLine: "PASS" } });
  const calls = [];
  let verdict = "FAIL\nExpected 10 tests, but none ran.";
  const ports = { execute: async ({ node }) => {
    calls.push(node.id);
    return node.id === "gate" ? verdict : "reviewed";
  }};
  const first = new Runner(dir, ports);
  first.start();
  await first.done;
  assert.deepEqual(calls, ["gate"]);
  assert.equal(first.s.status, "blocked");
  assert.match(first.s.nodes.gate.attempts[0].error, /output\.md/);
  verdict = "PASS\r\nAll 10 passed.";
  const retry = new Runner(dir, ports);
  retry.start("gate");
  await retry.done;
  assert.deepEqual(calls, ["gate", "gate", "review"]);
  assert.equal(retry.s.status, "succeeded");
});
test("bounded fan-out, explicit retry, immutable sibling outputs and join handoff", async (t) => {
  const dir = fixture(t, [
    ["root"],
    ["a", "root"],
    ["b", "root"],
    ["c", "root"],
    ["d", "root"],
    ["join", "a", "b", "c", "d"],
  ]);
  const jobs = new Map();
  const r = new Runner(dir, {
    execute: ({ node, prompt }) =>
      new Promise((ok, fail) => jobs.set(node.id, { ok, fail, prompt })),
  });
  r.start();
  assert.throws(() => new Runner(dir, {}), /live owner/);
  await step();
  jobs.get("root").ok("UNIQUE-ROOT");
  await step();
  assert.deepEqual([...jobs.keys()], ["root", "a", "b", "c"]);
  jobs.get("a").fail(Error("nope"));
  await step();
  assert(jobs.has("d"));
  for (const id of ["b", "c", "d"]) jobs.get(id).ok(`sibling-${id}`);
  await r.done;
  assert.equal(r.s.status, "blocked");
  assert(!jobs.has("join"));
  const launched = [];
  const retry = new Runner(dir, {
    execute: async ({ node, prompt }) => {
      launched.push(node.id);
      if (node.id === "join") {
        assert(!prompt.includes("UNIQUE-ROOT"));
        assert(prompt.includes("sibling-b"));
        assert(prompt.includes("TASK"));
      }
      return "result";
    },
  });
  retry.start("a");
  await retry.done;
  assert.deepEqual(launched, ["a", "join"]);
  assert.equal(retry.s.status, "succeeded");
  assert.equal(retry.s.nodes.b.attempts.length, 1);
  assert.throws(() => new Runner(dir, {}).start(), /terminal/);
});
test("no UI pauses, dismissed gate survives restart, approval is persisted before each launch and retried attempt", async (t) => {
  const dir = fixture(t, [["a"], ["b"]], true);
  let r = new Runner(dir, {});
  r.start();
  await r.done;
  assert.equal(r.s.nodes.a.status, "awaiting-approval");
  r = new Runner(dir, { approve: async () => undefined });
  r.start();
  await r.done;
  assert.equal(r.s.status, "paused");
  let batch = [];
  const ports = {
    approve: async (ns) => {
      batch = ns.map((n) => n.id);
      return "approve";
    },
    execute: async ({ node }) => {
      const a = loadState(dir).nodes[node.id].attempts.at(-1);
      assert(a.approved);
      if (node.id === "a" && a.number === 1) throw Error("failed");
      return "ok";
    },
  };
  r = new Runner(dir, ports);
  r.start();
  await r.done;
  assert.deepEqual(batch, ["a", "b"]);
  r = new Runner(dir, ports);
  r.start("a");
  await r.done;
  assert.deepEqual(batch, ["a"]);
  assert.equal(r.s.status, "succeeded");
});
test("cancel while dialog open cannot dispatch a late answer", async (t) => {
  const dir = fixture(t, [["a"]], true);
  let answer,
    started = false;
  const r = new Runner(dir, {
    approve: () => new Promise((ok) => (answer = ok)),
    execute: () => {
      started = true;
    },
  });
  r.start();
  await step();
  r.stop("cancelled");
  await r.done;
  answer("approve");
  await step();
  assert(!started);
  assert.equal(loadState(dir).nodes.a.status, "cancelled");
});
test("abandoned attempt becomes interrupted, never replayed by resume", async (t) => {
  const dir = fixture(t, [["a"]]);
  const state = loadState(dir);
  state.nodes.a = { status: "running", attempts: [{ number: 1 }] };
  save(dir, state);
  const r = new Runner(dir, {});
  r.start();
  await r.done;
  assert.equal(r.s.nodes.a.status, "interrupted");
  assert.equal(r.s.status, "blocked");
  state.version = 2;
  save(dir, state);
  assert.throws(() => new Runner(dir, {}), /version/);
});
test("recovery verifies live worker identity, not just PID", async (t) => {
  const dir = fixture(t, [["a"]]);
  const s = loadState(dir);
  s.nodes.a = {
    status: "running",
    attempts: [{ number: 1, worker: identity(process.pid) }],
  };
  save(dir, s);
  assert.throws(() => new Runner(dir, {}), /still alive/);
  s.nodes.a.attempts[0].worker.start = "different process";
  save(dir, s);
  const r = new Runner(dir, {});
  r.start();
  await r.done;
  assert.equal(r.s.nodes.a.status, "interrupted");
});
test("pause drains active work; changed saved output fails the next handoff", async (t) => {
  const dir = fixture(t, [["a"], ["b", "a"]]);
  let finish;
  const r = new Runner(dir, {
    execute: () => new Promise((ok) => (finish = ok)),
  });
  r.start();
  await step();
  r.stop("paused");
  finish("original");
  await r.done;
  assert.equal(r.s.nodes.b.status, "pending");
  writeFileSync(join(dir, r.s.nodes.a.output), "edited");
  const next = new Runner(dir, {});
  next.start();
  await next.done;
  assert.match(next.s.nodes.b.attempts[0].error, /Changed output/);
  assert.equal(next.s.nodes.a.attempts.length, 1);
});
test("shutdown interrupts active attempts and preserves queued approvals", async (t) => {
  const dir = fixture(t, [["a"], ["b"]], true, 1);
  const r = new Runner(dir, {
    approve: async () => "approve",
    execute: ({ signal }) =>
      new Promise((_, fail) =>
        signal.addEventListener("abort", () => fail(Error("shutdown"))),
      ),
  });
  r.start();
  await step();
  r.stop("paused", true);
  await r.done;
  assert.equal(r.s.nodes.a.status, "interrupted");
  assert.equal(r.s.nodes.b.status, "approved");
  const next = new Runner(dir, { execute: async () => "ok" });
  next.start();
  await next.done;
  assert.equal(next.s.nodes.b.status, "succeeded");
  assert.equal(next.s.nodes.a.attempts.length, 1);
  assert.equal(next.s.status, "blocked");
});
test("failed input validation or output commit never records success", async (t) => {
  const dir = fixture(t, [["a"], ["b", "a"]]);
  const r = new Runner(dir, {
    execute: async ({ dir }) => {
      mkdirSync(join(dir, "output.md"));
      return "ok";
    },
  });
  r.start();
  await r.done;
  assert.equal(r.s.nodes.a.status, "failed");
  assert.equal(r.s.nodes.b.status, "pending");
  const state = loadState(dir);
  state.task = "é".repeat(524288);
  save(dir, state);
  let called = false;
  const retry = new Runner(dir, {
    execute: () => {
      called = true;
    },
  });
  retry.start("a");
  await retry.done;
  assert(!called);
  assert.match(retry.s.nodes.a.attempts.at(-1).error, /1 MiB/);
});
