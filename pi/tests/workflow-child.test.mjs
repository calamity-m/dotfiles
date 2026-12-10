import test from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  mkdtempSync,
  readFileSync,
  writeFileSync,
  rmSync,
  openSync,
  closeSync,
  existsSync,
} from "node:fs";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { setTimeout as sleep } from "node:timers/promises";
import { execute, finalText } from "../extensions/workflow/child.ts";
import { readActivity } from "../extensions/workflow/activity.ts";
const path = (f) => new URL(f, import.meta.url).pathname;
const fake = path("./fixtures/workflow/fake-pi.mjs");
function fixture(t, input) {
  const dir = mkdtempSync(join(tmpdir(), "wf-pi-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, "input.md"), input);
  const lockFd = openSync(join(dir, "lock"), "w");
  t.after(() => closeSync(lockFd));
  const ctl = new AbortController();
  return {
    dir,
    prompt: input,
    cwd: dir,
    signal: ctl.signal,
    ctl,
    lockFd,
    node: { tools: [], model: "p/m", thinking: "off" },
    started() {},
  };
}
const run = (job, options = {}) => execute(job, { command: fake, ...options });
test("child submits RPC prompt and stores private transcript, LF-only parsing preserves Unicode separators", async (t) => {
  const prompt = "task\u2028with\u2029breaks";
  const job = fixture(t, prompt);
  assert.equal(await run(job), prompt);
  assert(readFileSync(join(job.dir, "events.jsonl"), "utf8").includes(prompt));
});
test("nonzero exit includes diagnostic", async (t) => {
  const job = fixture(t, "fail");
  await assert.rejects(run(job), /fixture diagnostic/);
  assert(readActivity(job.dir).activity.finishedAt);
});
test("activity is readable during a blocked worker and flushed when cancellation reaps it", async (t) => {
  const job = fixture(t, "hang");
  const running = run(job);
  const rejected = assert.rejects(running);
  t.after(() => job.ctl.abort());
  for (let i = 0; i < 300; i++) {
    const activity = readActivity(job.dir).activity;
    if (activity?.tools[0]?.label === "bash: npm test") break;
    await sleep(10);
  }
  const activity = readActivity(job.dir).activity;
  assert.equal(activity.tools[0].label, "bash: npm test");
  assert.equal(activity.tools[0].output, "Tests still running");
  assert.equal(activity.finishedAt, undefined);
  job.ctl.abort();
  await rejected;
  assert(readActivity(job.dir).activity.finishedAt >= activity.startedAt);
});
test("RPC settlement may precede the prompt acknowledgement", async (t) => {
  assert.equal(await run(fixture(t, "settle-before-ack")), "settle-before-ack");
});
test("rejected or handled prompts fail instead of waiting indefinitely", async (t) => {
  for (const input of ["reject-prompt", "handled-prompt"])
    await assert.rejects(run(fixture(t, input)), input === "reject-prompt" ? /fixture rejected prompt/ : /did not start/);
});
test("approval forwards the complete request, grants only once, and records the response", async (t) => {
  const job = fixture(t, "approval");
  let calls = 0;
  assert.equal(await run(job, { approve: async (request, signal) => {
    calls++;
    assert.equal(signal.aborted, false);
    assert.equal(request.method, "select");
    assert.deepEqual(request.options, ["Deny", "Allow once"]);
    assert.match(request.title, /full command\u2028with separator/);
    return "Allow once";
  } }), "allowed");
  assert.equal(calls, 1);
  assert.equal(readFileSync(join(job.dir, "executed"), "utf8"), "permission-1");
  const events = readFileSync(join(job.dir, "events.jsonl"), "utf8").trim().split("\n").map(JSON.parse);
  assert(events.some((e) => e.type === "extension_ui_request"));
  assert.deepEqual(events.find((e) => e.type === "workflow_ui_response"), {
    type: "workflow_ui_response", id: "permission-1", value: "Allow once",
  });
});
test("denial, dismissal, absent UI, invalid choice, and UI errors fail closed", async (t) => {
  for (const approve of [undefined, async () => "Deny", async () => undefined,
    async () => "not an option", async () => true, async () => { throw Error("UI gone"); }]) {
    const job = fixture(t, "approval");
    assert.equal(await run(job, { approve }), "denied");
    assert(!existsSync(join(job.dir, "executed")));
  }
});
test("confirm requests require a boolean true, unsupported dialogs are cancelled", async (t) => {
  for (const answer of [true, false, "Allow once", undefined]) {
    const job = fixture(t, "confirm");
    assert.equal(await run(job, { approve: async () => answer }), answer === true ? "allowed" : "denied");
  }
  for (const method of ["input", "editor"]) {
    const job = fixture(t, method);
    assert.equal(await run(job, { approve: async () => assert.fail("Unsupported dialog was forwarded") }), "denied");
  }
});
test("concurrent requests and workers correlate replies by ID without sharing grants", async (t) => {
  const jobs = [fixture(t, "approval-two"), fixture(t, "approval")];
  await Promise.all(jobs.map(async (job, i) => {
    const answer = await run(job, { approve: async (request) => i === 0 && request.id === "permission-1" ? "Allow once" : "Deny" });
    assert.equal(answer, "denied");
    assert.equal(existsSync(join(job.dir, "executed")), i === 0);
  }));
});
test("duplicate request IDs terminate the worker rather than reusing an approval", async (t) => {
  const job = fixture(t, "duplicate");
  await assert.rejects(run(job, { approve: async (_, signal) => {
    await new Promise((resolve) => signal.addEventListener("abort", resolve, { once: true }));
    return "Allow once";
  } }));
  assert(!existsSync(join(job.dir, "executed")));
});
test("timeout dismisses a pending request and does not accept a late grant", async (t) => {
  const job = fixture(t, "approval-timeout");
  assert.equal(await run(job, { approve: async (_, signal) => {
    await new Promise((resolve) => signal.addEventListener("abort", resolve, { once: true }));
    return "Allow once";
  } }), "denied");
  assert(!existsSync(join(job.dir, "executed")));
});
test("timeout fails closed even if the UI never resolves or handles cancellation", async (t) => {
  for (const input of ["approval-timeout", "approval-timeout-zero"]) {
    const job = fixture(t, input);
    assert.equal(await run(job, { approve: async () => new Promise(() => {}) }), "denied");
    assert(!existsSync(join(job.dir, "executed")));
  }
});
test("worker exit aborts its parent dialog and discards a late grant", async (t) => {
  const job = fixture(t, "exit-pending");
  let aborted = false;
  await assert.rejects(run(job, { approve: async (_, signal) => {
    await new Promise((resolve) => signal.addEventListener("abort", () => { aborted = true; resolve(); }, { once: true }));
    return "Allow once";
  } }));
  assert(aborted);
  assert(!existsSync(join(job.dir, "executed")));
});
test("cancellation dismisses pending approval and never executes a late grant", async (t) => {
  const job = fixture(t, "approval");
  let shown;
  const ready = new Promise((resolve) => { shown = resolve; });
  const result = run(job, { approve: async (_, signal) => {
    shown();
    await new Promise((resolve) => signal.addEventListener("abort", resolve, { once: true }));
    return "Allow once";
  } });
  await ready;
  job.ctl.abort();
  await assert.rejects(result);
  assert(!existsSync(join(job.dir, "executed")));
});
test("malformed, incomplete, aborted, empty and tool-only responses rejected", async (t) => {
  const { dir } = fixture(t, "");
  const file = join(dir, "log");
  const msg = (reason, content) =>
    JSON.stringify({
      type: "message_end",
      message: { role: "assistant", stopReason: reason, content },
    }) + "\n";
  const ok = '{"type":"agent_settled","aborted":false}\n';
  for (const log of [
    "oops\n",
    ok,
    msg("stop", []) + ok,
    msg("toolUse", [{ type: "toolCall" }]) + ok,
    msg("error", []) + ok,
    msg("stop", [{ type: "text", text: "earlier" }]) + msg("stop", []) + ok,
    msg("stop", []),
    "{}\n",
    ok.slice(0, -1),
  ]) {
    writeFileSync(file, log);
    await assert.rejects(finalText(file));
  }
});
async function worker(dir) {
  const file = join(dir, "worker.pid");
  for (let i = 0; i < 200 && !existsSync(file); i++) await sleep(10);
  return Number(readFileSync(file));
}
test("cancellation escalates past ignored TERM and waits for exit", async (t) => {
  const job = fixture(t, "hang"),
    p = run(job);
  const pid = await worker(job.dir);
  job.ctl.abort();
  await assert.rejects(p);
  assert.throws(() => process.kill(pid, 0), /ESRCH/);
});
test("worker group dies on parent loss, including while waiting for approval", async (t) => {
  for (const input of ["hang", "approval"]) {
    const { dir, lockFd } = fixture(t, input);
    const proc = spawn(
      process.execPath,
      [path("../extensions/workflow/supervise.mjs"), fake],
      { cwd: dir, stdio: ["pipe", "ignore", "ignore", "pipe", lockFd] },
    );
    proc.stdin.write(JSON.stringify({ type: "prompt", id: "p", message: input }) + "\n");
    const pid = await worker(dir);
    const ended = once(proc, "exit");
    proc.stdio[3].destroy();
    await ended;
    assert.throws(() => process.kill(pid, 0), /ESRCH/);
    assert(!existsSync(join(dir, "executed")));
  }
});
