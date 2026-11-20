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
    cwd: dir,
    signal: ctl.signal,
    ctl,
    lockFd,
    node: { tools: [], model: "p/m", thinking: "off" },
    started() {},
  };
}
test("child streams stdin and stores private transcript, LF-only parsing preserves Unicode separators", async (t) => {
  const prompt = "task\u2028with\u2029breaks";
  const job = fixture(t, prompt);
  assert.equal(await execute(job, fake), prompt);
  assert(readFileSync(join(job.dir, "events.jsonl"), "utf8").includes(prompt));
});
test("nonzero exit includes diagnostic", async (t) => {
  await assert.rejects(execute(fixture(t, "fail"), fake), /fixture diagnostic/);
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
    p = execute(job, fake);
  const pid = await worker(job.dir);
  job.ctl.abort();
  await assert.rejects(p);
  assert.throws(() => process.kill(pid, 0), /ESRCH/);
});
test("worker group dies on loss of parent liveness pipe", async (t) => {
  const { dir, lockFd } = fixture(t, "hang");
  const input = openSync(join(dir, "input.md"), "r");
  const proc = spawn(
    process.execPath,
    [path("../extensions/workflow/supervise.mjs"), fake],
    { cwd: dir, stdio: [input, "ignore", "ignore", "pipe", lockFd] },
  );
  closeSync(input);
  const pid = await worker(dir);
  const ended = once(proc, "exit");
  proc.stdio[3].destroy();
  await ended;
  assert.throws(() => process.kill(pid, 0), /ESRCH/);
});
