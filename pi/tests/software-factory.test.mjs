import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { load, resolve } from "../extensions/workflow/definitions.ts";
import { unrollRounds } from "../extensions/workflow/rounds.ts";
import { Runner } from "../extensions/workflow/runner.ts";
import { create, loadState } from "../extensions/workflow/state.ts";

const round = (n) => [`r${n}-implement`, `r${n}-review`, `r${n}-judge`];

async function factory(t, verdicts, { reversed = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), "wf-factory-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const { definition } = await load(fileURLToPath(new URL("../workflows/", import.meta.url)), "software-factory");
  const graph = resolve(
    { ...definition, nodes: reversed ? definition.nodes.toReversed() : definition.nodes },
    "software-factory", { model: "p/m", thinking: "off", tools: ["read", "edit"] }, [],
  );
  const dir = join(root, create(root, graph, "ORIGINAL TASK", root, false));
  const calls = [], approvals = [], prompts = new Map();
  const ports = {
    approve: async (nodes) => {
      approvals.push(nodes.map(({ id }) => id));
      return "approve";
    },
    execute: async ({ node, prompt }) => {
      calls.push(node.id);
      prompts.set(node.id, prompt);
      return node.id.endsWith("-judge") ? verdicts.shift() : `report from ${node.id}`;
    },
  };
  return { dir, calls, approvals, prompts, ports, state: () => loadState(dir) };
}

async function run(dir, ports, retry) {
  const runner = new Runner(dir, ports);
  runner.start(retry);
  await runner.done;
}

function assertSkipped(s, rounds) {
  for (const n of rounds.flatMap(round)) {
    assert.equal(s.nodes[n].status, "skipped", n);
    assert.deepEqual(s.nodes[n].attempts, []);
    assert.ok(s.nodes[n].skipReason);
  }
}

test("round expansion rejects invalid limits and identifies a single final round", () => {
  for (const count of [0, -1, 2.5, Infinity])
    assert.throws(() => unrollRounds(count, () => []), /positive integer/);
  const seen = [];
  unrollRounds(1, ({ id, previous, last }) => {
    seen.push([id("step"), previous, last]);
    return [];
  });
  assert.deepEqual(seen, [["r1-step", undefined, true]]);
});

test("DONE skips unused rounds without launching or approving them, even in reverse definition order", async (t) => {
  const f = await factory(t, ["DONE\r\nFinished"], { reversed: true });
  await run(f.dir, f.ports);
  const s = f.state();
  assert.equal(s.status, "succeeded");
  assert.equal(s.nodes["r1-judge"].verdict, "DONE");
  assert.deepEqual(f.calls, round(1));
  assert.deepEqual(f.approvals, [["r1-implement"]]);
  assertSkipped(s, [2, 3]);
});

test("a judge finishing during pause still settles skipped rounds and the run outcome", async (t) => {
  const f = await factory(t, ["DONE"]);
  const runner = new Runner(f.dir, {
    ...f.ports,
    execute: async (job) => {
      if (job.node.id === "r1-judge") runner.stop("paused");
      return f.ports.execute(job);
    },
  });
  runner.start();
  await runner.done;
  assert.equal(f.state().status, "succeeded");
  assert.deepEqual(f.calls, round(1));
  assertSkipped(f.state(), [2, 3]);
});

test("REVISE persists the accepted findings and waits for fresh implementation approval on resume", async (t) => {
  const f = await factory(t, ["REVISE\nACCEPTED FINDING", "DONE\nFinished"]);
  await run(f.dir, { ...f.ports, approve: async (nodes) => {
    const answer = await f.ports.approve(nodes);
    return nodes[0].id === "r2-implement" ? "remain paused" : answer;
  }});
  assert.equal(f.state().status, "paused");
  assert.equal(f.state().nodes["r2-implement"].status, "awaiting-approval");
  assert.deepEqual(f.calls, round(1));
  await run(f.dir, f.ports);
  const s = f.state();
  assert.equal(s.status, "succeeded");
  assertSkipped(s, [3]);
  assert.deepEqual(f.calls, [...round(1), ...round(2)]);
  assert.deepEqual(f.approvals, [["r1-implement"], ["r2-implement"], ["r2-implement"]]);
  const prompt = f.prompts.get("r2-implement");
  assert.match(prompt, /ORIGINAL TASK/);
  assert.match(prompt, /# Dependency: r1-judge\nREVISE\nACCEPTED FINDING/);
  assert.doesNotMatch(prompt, /report from r1-review/);
});

for (const [label, verdicts, completed] of [
  ["BLOCKED", ["BLOCKED\nNeed user input"], [1]],
  ["exhausted budget", ["REVISE", "REVISE", "REVISE\nRemaining work"], [1, 2, 3]],
]) {
  test(`${label} ends incomplete rather than successful`, async (t) => {
    const f = await factory(t, [...verdicts]);
    await run(f.dir, f.ports);
    const s = f.state();
    assert.equal(s.status, "incomplete");
    assert.deepEqual(f.calls, completed.flatMap(round));
    assert.deepEqual(f.approvals, completed.map((n) => [`r${n}-implement`]));
    assertSkipped(s, [1, 2, 3].filter((n) => !completed.includes(n)));
    assert.throws(() => new Runner(f.dir, {}).start(), /terminal/);
  });
}

test("a malformed verdict is retryable without redoing implementation or review", async (t) => {
  const f = await factory(t, ["DONE \nNot an exact token", "DONE\nFinished"]);
  await run(f.dir, f.ports);
  const s = f.state();
  assert.equal(s.status, "blocked");
  assert.equal(s.nodes["r1-judge"].status, "failed");
  assert.equal(s.nodes["r1-judge"].verdict, undefined);
  assert.match(s.nodes["r1-judge"].attempts[0].error, /got "DONE "/);
  assert.equal(s.nodes["r2-implement"].status, "pending");
  assert.match(readFileSync(join(f.dir, "r1-judge/attempt-1/output.md"), "utf8"), /Not an exact token/);
  await run(f.dir, f.ports, "r1-judge");
  assert.equal(f.state().status, "succeeded");
  assert.deepEqual(f.calls, [...round(1), "r1-judge"]);
  assert.deepEqual(f.approvals, [["r1-implement"]]);
});
