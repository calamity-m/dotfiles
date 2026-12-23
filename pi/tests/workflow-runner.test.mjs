import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { execute } from "../extensions/workflow/child.ts";
import { Runner } from "../extensions/workflow/runner.ts";
import {
  create,
  identity,
  loadState,
  save,
} from "../extensions/workflow/state.ts";
import { hash, resolve } from "../extensions/workflow/definitions.ts";
import goal from "../workflows/goal.ts";
const digest = hash("demo");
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
        ...("run" in (overrides[id] ?? {}) ? {} : { instruction: { prompt: "inspect" } }),
        ...overrides[id],
      })),
    },
    "demo",
    { model: "p/m", thinking: "off", tools: [] },
    [],
    digest,
  );
  return join(root, create(root, graph, "TASK", root, each));
}
test("sessionFrom forks the successful ancestor on every retry without adding a Markdown input", async (t) => {
  const agent = { instruction: { prompt: "session" } };
  const dir = fixture(t, [["build"], ["check", "build"], ["fix", "check"]], false, 1, {
    build: agent, fix: { ...agent, sessionFrom: "build" },
  });
  const command = new URL("./fixtures/workflow/fake-pi.mjs", import.meta.url).pathname;
  const ports = { execute: async (job) => {
    const result = await execute(job, { command });
    if (job.node.id !== "check" && job.dir.endsWith("attempt-1")) throw Error("retry");
    return result;
  }};
  for (const retry of [undefined, "build", "fix"]) {
    const runner = new Runner(dir, ports);
    runner.start(retry);
    await runner.done;
    assert.equal(runner.s.status, retry === "fix" ? "succeeded" : "blocked");
  }
  const session = (id, attempt) => join(dir, id, `attempt-${attempt}`, "sessions", "fixture.jsonl");
  const source = session("build", 2);
  assert.ok(!JSON.parse(readFileSync(source)).includes("--fork"));
  for (const attempt of [1, 2]) {
    const args = JSON.parse(readFileSync(session("fix", attempt)));
    assert.equal(args[args.indexOf("--fork") + 1], source);
    const prompt = readFileSync(join(dir, "fix", `attempt-${attempt}`, "input.md"), "utf8");
    assert.match(prompt, /# Dependency: check/);
    assert.doesNotMatch(prompt, /# Dependency: build/);
  }
});
test("goal routes REVISE to the next approved implementation with the prior session and findings", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "wf-goal-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const graph = resolve(goal, "goal", { model: "p/m", thinking: "off", tools: [] }, [], digest);
  const dir = join(root, create(root, graph, "TASK", root, false));
  const approvals = [];
  const jobs = [];
  const runner = new Runner(dir, {
    approve: async (nodes) => {
      approvals.push(...nodes.map(n => n.id));
      return "approve";
    },
    execute: async (job) => {
      jobs.push(job);
      if (job.node.id === "r1-check") return "REVISE\nAdd the missing test.";
      if (job.node.id === "r2-check") return "DONE";
      mkdirSync(join(job.dir, "sessions"));
      writeFileSync(join(job.dir, "sessions", "session.jsonl"), "");
      return "Implemented";
    },
  });
  runner.start();
  await runner.done;
  assert.equal(runner.s.status, "succeeded");
  assert.deepEqual(approvals, ["r1-implement", "r2-implement"]);
  assert.deepEqual(jobs.map(j => j.node.id), ["r1-implement", "r1-check", "r2-implement", "r2-check"]);
  assert.equal(jobs[2].forkSession, join(jobs[0].dir, "sessions", "session.jsonl"));
  assert.match(jobs[2].prompt, /# Dependency: r1-check\nREVISE\nAdd the missing test\./);
});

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
test("callbacks run without an agent and hand off verified direct dependency reports", async (t) => {
  const calls = [];
  const cwd = process.cwd();
  let dir;
  const callbacks = {
    source: { run: () => "READY\nsource report", verdicts: { READY: "ok", OTHER: "ok" } },
    skip: { run: () => assert.fail("skipped callback ran"), when: { source: "source", verdict: "OTHER" } },
    local: { async run(ctx) {
      await step();
      assert.equal(process.cwd(), cwd);
      assert.equal(ctx.cwd, join(dir, ".."));
      assert.equal(ctx.task, "TASK");
      assert.deepEqual(ctx.inputs, { source: "READY\nsource report" });
      assert(!ctx.signal.aborted);
      return "PASS\nlocal report";
    }, requiredFirstLine: "PASS" },
  };
  dir = fixture(t, [["source"], ["local", "source"], ["skip", "source"]], false, 3, callbacks);
  const runner = new Runner(dir, {
    execute: () => assert.fail("agent executor called in callback-only run"),
    callback: (name, node, context) => {
      assert.equal(name, "demo");
      assert.deepEqual(node.callback, { definitionHash: digest });
      calls.push(node.id);
      return callbacks[node.id].run(context);
    },
  });
  runner.start();
  await runner.done;
  assert.equal(runner.s.status, "succeeded");
  assert.deepEqual(calls, ["source", "local"]);
  assert.equal(runner.s.nodes.skip.status, "skipped");
  const attempt = join(dir, "local/attempt-1");
  assert.deepEqual(readdirSync(attempt).sort(), ["input.md", "output.md"]);
  assert.equal(readFileSync(join(attempt, "input.md"), "utf8"), "# Original task\nTASK\n\n# Dependency: source\nREADY\nsource report");
  assert.equal(readFileSync(join(attempt, "output.md"), "utf8"), "PASS\nlocal report");
  assert.deepEqual(runner.s.nodes.local.attempts, [{ number: 1, outputHash: hash("PASS\nlocal report") }]);
});

test("pausing and resuming a mixed run does not replay a completed callback", async (t) => {
  const calls = [];
  let release;
  const dir = fixture(t, [["source"], ["inspect", "source"], ["final", "inspect"]], false, 1, {
    source: { run() {} }, final: { run() {} },
  });
  const ports = {
    execute: async ({ node, prompt }) => {
      calls.push(node.id);
      assert.match(prompt, /Dependency: source\nlocal report/);
      return "agent report";
    },
    callback: (_, node, { inputs }) => {
      calls.push(node.id);
      if (node.id === "source") return new Promise((ok) => { release = ok; });
      assert.deepEqual(inputs, { inspect: "agent report" });
      return "final report";
    },
  };
  const first = new Runner(dir, ports);
  first.start();
  await step();
  first.stop("paused");
  release("local report");
  await first.done;
  assert.deepEqual(calls, ["source"]);
  assert.equal(first.s.nodes.source.status, "succeeded");
  assert.equal(first.s.nodes.final.status, "pending");

  const next = new Runner(dir, ports);
  next.start();
  await next.done;
  assert.deepEqual(calls, ["source", "inspect", "final"]);
  assert.equal(next.s.status, "succeeded");
});

test("callback dependencies are hash-checked before the callback port is called", async (t) => {
  const dir = fixture(t, [["source"], ["local", "source"]], false, 1, {
    local: { run() {}, approval: "manual" },
  });
  const first = new Runner(dir, { execute: async () => "original" });
  first.start();
  await first.done;
  assert.equal(first.s.nodes.local.status, "awaiting-approval");

  writeFileSync(join(dir, first.s.nodes.source.output), "edited");
  let calls = 0;
  const resume = new Runner(dir, {
    approve: async () => "approve",
    callback: () => { calls++; return "unexpected"; },
  });
  resume.start();
  await resume.done;
  assert.equal(calls, 0);
  assert.match(resume.s.nodes.local.attempts[0].error, /Changed output: source/);
});

test("invalid or failed callback reports require an explicit retry", async (t) => {
  for (const [callback, error, saved] of [
    [() => " \n ", /Empty final text/],
    [() => ({ text: "not a string" }), /Expected final text to be a string/],
    [() => { throw Error("thrown"); }, /thrown/],
    [async () => { throw Error("rejected"); }, /rejected/],
    [() => "FAIL\nreview", /Review gate did not return/, "FAIL\nreview"],
  ]) {
    const dir = fixture(t, [["local"]], false, 1, { local: { run() {}, requiredFirstLine: "PASS" } });
    let calls = 0;
    const ports = {
      callback: () => ++calls === 1 ? callback() : "PASS",
    };
    const first = new Runner(dir, ports);
    first.start();
    await first.done;
    const failed = first.s.nodes.local;
    assert.equal(failed.status, "failed");
    assert.equal(failed.output, undefined);
    assert.equal(failed.attempts[0].outputHash, undefined);
    assert.match(failed.attempts[0].error, error);
    const report = join(dir, "local/attempt-1/output.md");
    if (saved) assert.equal(readFileSync(report, "utf8"), saved);
    else assert(!existsSync(report));

    const resume = new Runner(dir, ports);
    resume.start();
    await resume.done;
    assert.equal(resume.s.status, "blocked");
    assert.equal(calls, 1);

    const retry = new Runner(dir, ports);
    retry.start("local");
    await retry.done;
    assert.equal(calls, 2);
    assert.equal(retry.s.status, "succeeded");
    assert.equal(retry.s.nodes.local.attempts[1].number, 2);
  }
});

test("saved handoff feeds both consumer kinds without changing the default directory or report", async (t) => {
  const dir = fixture(t, [
    ["producer"], ["agent", "producer"], ["local", "producer"],
    ["default-agent", "producer"], ["default-local", "producer"],
  ], false, 3, {
    producer: { run() {}, verdicts: { READY: "ok" } },
    agent: { cwdFrom: "producer", approval: "manual", when: { source: "producer", verdict: "READY" } },
    local: { run() {}, cwdFrom: "producer", approval: "manual" },
    "default-local": { run() {} },
  });
  const original = loadState(dir).cwd;
  const worktree = join(original, "worktree");
  const report = `READY\nThe report mentions ${join(original, "other")}.`;
  const processCwd = process.cwd();
  const calls = new Map();
  const ports = {
    async callback(_, { id }, { cwd, inputs }) {
      assert.equal(process.cwd(), processCwd);
      calls.set(id, { cwd, input: inputs.producer });
      if (id !== "producer") return "ok";
      mkdirSync(worktree);
      return { report, cwd: worktree };
    },
    async execute({ node, cwd, prompt }) {
      assert.equal(process.cwd(), processCwd);
      assert(!prompt.includes(worktree));
      calls.set(node.id, { cwd, input: prompt.split("# Dependency: producer\n")[1] });
      return "ok";
    },
  };

  const first = new Runner(dir, ports);
  first.start();
  await first.done;
  const saved = loadState(dir);
  assert.equal(saved.status, "paused");
  assert.equal(saved.cwd, original);
  assert.equal(saved.nodes.producer.verdict, "READY");
  assert.equal(saved.nodes.producer.exportedCwd, worktree);
  assert.equal(readFileSync(join(dir, saved.nodes.producer.output), "utf8"), report);
  assert.equal(saved.nodes.producer.attempts[0].outputHash, hash(report));
  assert.deepEqual([...calls.keys()].sort(), ["default-agent", "default-local", "producer"]);
  assert.deepEqual(calls.get("producer"), { cwd: original, input: undefined });
  for (const id of ["default-agent", "default-local"])
    assert.deepEqual(calls.get(id), { cwd: original, input: report });

  const resumed = new Runner(dir, { ...ports, approve: async () => "approve" });
  resumed.start();
  await resumed.done;
  assert.equal(resumed.s.status, "succeeded");
  assert.equal(resumed.s.cwd, original);
  assert.equal(resumed.s.nodes.producer.attempts.length, 1);
  for (const id of ["agent", "local"])
    assert.deepEqual(calls.get(id), { cwd: worktree, input: report });
});

test("missing or invalid saved directories fail before consumer dispatch", async (t) => {
  for (const reason of ["no export", "removed", "file"]) {
    await t.test(reason, async (t) => {
      const dir = fixture(t, [["producer"], ["consumer", "producer"]], false, 1, {
        producer: { run() {} },
        consumer: { cwdFrom: "producer", approval: "manual" },
      });
      const worktree = join(dir, "worktree");
      mkdirSync(worktree);
      const report = `Ready: ${worktree}`;
      let producerCalls = 0;
      const callback = () => {
        producerCalls++;
        return reason === "no export" ? report : { report, cwd: worktree };
      };
      const first = new Runner(dir, { callback });
      first.start();
      await first.done;
      assert.equal(first.s.status, "paused");
      const launched = [];
      const ports = {
        callback,
        execute: async ({ cwd }) => { launched.push(cwd); return "ok"; },
        approve: async () => {
          // The path can disappear while a launch approval is pending.
          if (reason !== "no export") rmSync(worktree, { recursive: true });
          if (reason === "file") writeFileSync(worktree, "replacement");
          return "approve";
        },
      };
      const resumed = new Runner(dir, ports);
      resumed.start();
      await resumed.done;
      const consumer = loadState(dir).nodes.consumer;
      assert.deepEqual(launched, []);
      assert.equal(consumer.status, "failed");
      const error = consumer.attempts[0].error;
      assert.match(error, /cwdFrom producer/);
      if (reason === "no export") {
        assert.match(error, /no directory was published/);
      } else {
        assert(error.includes(worktree));
        assert.match(error, /not a directory/);
        rmSync(worktree, { force: true });
        mkdirSync(worktree);
        const retry = new Runner(dir, { ...ports, approve: async () => "approve" });
        retry.start("consumer");
        await retry.done;
        assert.equal(retry.s.status, "succeeded");
        assert.deepEqual(launched, [worktree]);
      }
      assert.equal(producerCalls, 1);
    });
  }
});

test("invalid structured results and failed gates never publish a directory", async (t) => {
  const dir = fixture(t, [["producer"], ["consumer", "producer"]], false, 1, {
    producer: { run() {}, requiredFirstLine: "PASS" },
    consumer: { cwdFrom: "producer" },
  });
  const file = join(dir, "file");
  writeFileSync(file, "");
  let retry;
  for (const [result, error] of [
    [{ report: "PASS", cwd: "" }, /absolute directory path/],
    [{ report: "PASS", cwd: "." }, /absolute directory path/],
    [{ report: "PASS", cwd: join(dir, "missing") }, /not a directory/],
    [{ report: "PASS", cwd: file }, /not a directory/],
    [{ report: "PASS" }, /absolute directory path/],
    [{ report: " ", cwd: dir }, /Empty final text/],
    [{ report: "FAIL", cwd: dir }, /Review gate did not return/],
  ]) {
    const r = new Runner(dir, { callback: () => result });
    r.start(retry);
    await r.done;
    retry = "producer";
    const { producer, consumer } = loadState(dir).nodes;
    assert.equal(producer.status, "failed");
    assert.match(producer.attempts.at(-1).error, error);
    assert.equal(producer.exportedCwd, undefined);
    assert.equal(producer.output, undefined);
    assert.equal(producer.attempts.at(-1).outputHash, undefined);
    assert.equal(consumer.status, "pending");
  }
});

test("abort discards even a late successful handoff", async (t) => {
  const dir = fixture(t, [["local"]], false, 1, { local: { run() {} } });
  for (const [mode, status] of [["paused", "interrupted"], ["cancelled", "cancelled"]]) {
    let signal;
    const r = new Runner(dir, {
      callback: (_, __, ctx) => {
        signal = ctx.signal;
        return new Promise((ok) => signal.addEventListener("abort",
          () => ok({ report: "too late", cwd: ctx.cwd }), { once: true }));
      },
    });
    r.start(mode === "cancelled" ? "local" : undefined);
    await step();
    r.stop(mode, true);
    await r.done;
    assert(signal.aborted);
    const record = loadState(dir).nodes.local;
    const attempt = record.attempts.at(-1);
    assert.equal(record.status, status);
    assert.equal(record.exportedCwd, undefined);
    assert.equal(record.output, undefined);
    assert.equal(attempt.outputHash, undefined);
    assert(!existsSync(join(dir, `local/attempt-${attempt.number}/output.md`)));
  }
});

test("orphaned callbacks without worker identity become interrupted until explicitly retried", async (t) => {
  const dir = fixture(t, [["local"]], false, 1, { local: { run() {} } });
  const state = loadState(dir);
  state.nodes.local = { status: "running", attempts: [{ number: 1 }] };
  save(dir, state);
  let calls = 0;
  const ports = { callback: () => { calls++; return "successful retry"; } };
  const resume = new Runner(dir, ports);
  resume.start();
  await resume.done;
  assert.equal(calls, 0);
  assert.equal(resume.s.nodes.local.status, "interrupted");
  assert.match(resume.s.nodes.local.attempts[0].error, /inspect side effects before retry/);

  const retry = new Runner(dir, ports);
  retry.start("local");
  await retry.done;
  assert.equal(calls, 1);
  assert.equal(retry.s.status, "succeeded");
  assert.equal(retry.s.nodes.local.attempts[1].number, 2);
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
