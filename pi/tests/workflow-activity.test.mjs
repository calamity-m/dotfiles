import assert from "node:assert/strict";
import test from "node:test";
import {
  mkdtempSync, mkdirSync, readFileSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  ActivityTracker, activityReport, activitySummary, duration, readActivity, trackActivity,
} from "../extensions/workflow/activity.ts";

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "wf-activity-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
const start = (id, command) => ({ type: "tool_execution_start", toolCallId: id, toolName: "bash", args: { command } });
const result = (text) => ({ content: [{ type: "text", text }] });
const end = (id, text, isError = false) => ({ type: "tool_execution_end", toolCallId: id, toolName: "bash", result: result(text), isError });

test("activity tracks concurrent tools, streaming, user waits, errors and settlement without retaining thinking", () => {
  const tracker = new ActivityTracker(1000);
  const s = tracker.value;
  tracker.record({ type: "agent_start" }, 1000);
  tracker.record({ type: "message_update", assistantMessageEvent: { type: "thinking_delta", delta: "PRIVATE REASONING" } }, 1100);
  assert.match(activitySummary(s, 4000), /3s elapsed · Model thinking · last event 2s ago/);
  assert(!JSON.stringify(s).includes("PRIVATE"));
  tracker.record({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "Running checks" } }, 1200);
  assert.equal(s.assistant, "Running checks");
  tracker.record(start("a", "npm test"), 2000);
  tracker.record(start("b", "npm run lint"), 3000);
  tracker.record({ type: "tool_execution_update", toolCallId: "a", partialResult: result("12 tests passed") }, 3500);
  assert.equal(s.tools[0].output, "12 tests passed");
  assert.match(activitySummary(s, 5000), /bash: npm test \| bash: npm run lint/);
  tracker.record({ type: "extension_ui_request", id: "approve", method: "select", title: "Allow network?" }, 4000);
  assert.match(activitySummary(s, 5000), /Waiting for user: Allow network/);
  tracker.record({ type: "workflow_ui_response", id: "approve", cancelled: true }, 4100);
  assert.equal(s.approvals.length, 0);
  assert.match(s.recent.at(-1).text, /denied\/cancelled/);
  tracker.record(end("a", "sandbox escalation denied; command was not executed", true), 4500);
  assert.deepEqual(s.tools.map((t) => t.id), ["b"]);
  assert.match(s.recent.at(-1).text, /ERROR bash: npm test — sandbox escalation denied/);
  tracker.record(end("b", "lint passed"), 4600);
  tracker.record({ type: "auto_retry_start", attempt: 1, maxAttempts: 3, errorMessage: "429 throttled" }, 4700);
  assert.match(activitySummary(s, 5000), /Retry 1\/3/);
  assert.match(s.recent.at(-1).text, /429 throttled/);
  tracker.record({ type: "compaction_start" }, 4800);
  assert.match(activitySummary(s), /Compacting context/);
  tracker.record({ type: "compaction_end", errorMessage: "context failed" }, 4900);
  assert.match(s.recent.at(-1).text, /Compaction failed: context failed/);
  tracker.record({ type: "agent_settled", aborted: false }, 5000);
  assert.match(activitySummary(s, 5000), /Agent settled; saving report/);
  assert.equal(s.tools.length, 0);
  assert.equal(s.approvals.length, 0);
  assert(s.recent.length <= 8);
});

test("snapshots are private, bounded, throttled, flushed on close, and stop their timer", (t) => {
  const dir = fixture(t);
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 10000 });
  const recorder = trackActivity(dir);
  const snapshot = () => JSON.parse(readFileSync(join(dir, "activity.json"), "utf8"));
  assert.equal(snapshot().phase, "Starting worker");
  for (let i = 0; i < 30; i++) {
    recorder.record({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "output".repeat(1000) } });
  }
  recorder.record(start("check", "npm test"));
  assert.equal(snapshot().tools.length, 0, "streaming does not rewrite a snapshot on every delta");
  t.mock.timers.tick(1000);
  assert.equal(snapshot().tools[0].label, "bash: npm test");
  assert(snapshot().assistant.length <= 1000);
  assert(statSync(join(dir, "activity.json")).size < 64 * 1024);
  assert.equal(statSync(join(dir, "activity.json")).mode & 0o777, 0o600);
  recorder.record(end("check", "passed"));
  recorder.close();
  assert.equal(snapshot().finishedAt, 11000);
  assert.equal(snapshot().tools.length, 0);
  const saved = readFileSync(join(dir, "activity.json"), "utf8");
  t.mock.timers.tick(5000);
  assert.equal(readFileSync(join(dir, "activity.json"), "utf8"), saved);
  assert.match(activitySummary(snapshot(), 20000), /^1s elapsed/);
});

test("monitoring failures cannot fail a worker, follow symlinks, or overwrite their target", (t) => {
  const dir = fixture(t);
  const target = join(dir, "keep");
  writeFileSync(target, "untouched");
  symlinkSync(target, join(dir, "activity.json.tmp"));
  const recorder = trackActivity(dir);
  assert.doesNotThrow(() => { recorder.record(start("a", "echo check")); recorder.close(); });
  assert.equal(readFileSync(target, "utf8"), "untouched");
  assert.match(readActivity(dir).warning, /No activity saved/);
  const second = join(dir, "second");
  mkdirSync(second);
  const malformed = trackActivity(second);
  assert.doesNotThrow(() => malformed.record({ type: "message_update", assistantMessageEvent: { type: 123 } }));
  malformed.close();
});

test("older workers use a bounded complete-record tail and disclose incomplete history", (t) => {
  const dir = fixture(t);
  const events = [
    { type: "message_update", assistantMessageEvent: { type: "thinking_delta", delta: "private".repeat(20000) } },
    start("a", "npm test"), end("a", "network denied", true),
    { type: "tool_execution_update", toolCallId: "b", toolName: "bash", args: { command: "npm run build" }, partialResult: result("Compiling") },
  ].map((event) => JSON.stringify(event) + "\n").join("");
  writeFileSync(join(dir, "events.jsonl"), events + '{"type":"agent_settled"');
  const { activity, warning } = readActivity(dir);
  assert.match(warning, /Log preview only/);
  assert.match(activitySummary(activity), /bash: npm run build/);
  assert.match(activity.recent.at(-1).text, /ERROR bash: npm test — network denied/);
  assert.equal(activity.tools[0].startedAt, undefined);
  assert.equal(activity.tools[0].output, "Compiling");
  assert(!JSON.stringify(activity).includes("private"));
  assert.equal(activity.startedAt, undefined);
  assert.equal(activity.updatedAt, statSync(join(dir, "events.jsonl")).mtimeMs);
});

test("stale or invalid snapshots fall back to the event log", (t) => {
  const dir = fixture(t);
  const snapshot = new ActivityTracker(1000).value;
  writeFileSync(join(dir, "activity.json"), JSON.stringify(snapshot));
  writeFileSync(join(dir, "events.jsonl"), JSON.stringify(start("a", "current check")) + "\n");
  utimesSync(join(dir, "events.jsonl"), 10, 10);
  assert.match(readActivity(dir).warning, /Log preview only/);
  assert.match(activitySummary(readActivity(dir).activity), /current check/);
  for (const invalid of ["bad json", JSON.stringify({ ...snapshot, tools: [null] }), JSON.stringify({ ...snapshot, recent: [{ at: 9e99, text: "bad date" }] }), "x".repeat(100000)]) {
    writeFileSync(join(dir, "activity.json"), invalid);
    assert.match(activitySummary(readActivity(dir).activity), /current check/);
  }
});

test("live reports sanitize terminal controls, bound stderr and refuse nonregular artifacts", (t) => {
  const dir = fixture(t);
  const tracker = new ActivityTracker(Date.now());
  tracker.record(start("a", "printf '```'\x1b[31m"), Date.now());
  tracker.record({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "Assistant update\x1b]2;title\x07" } }, Date.now());
  writeFileSync(join(dir, "activity.json"), JSON.stringify(tracker.value));
  writeFileSync(join(dir, "stderr.log"), "discard prefix".repeat(10000) + "\nfixture error\x1b[31m");
  const report = activityReport(dir, "running");
  assert.match(report, /Status: running/);
  assert.match(report, /Tool: bash: printf '```'/);
  assert.match(report, /Latest assistant text: Assistant update/);
  assert.match(report, /fixture error/);
  assert(report.startsWith("````\n"));
  assert(!report.includes("\x1b"));
  assert(report.length < 10000);
  assert.match(activityReport(dir, "interrupted"), /Last observed tool: bash: printf/);
  rmSync(join(dir, "activity.json"));
  symlinkSync(join(dir, "stderr.log"), join(dir, "activity.json"));
  mkdirSync(join(dir, "events.jsonl"));
  assert.match(readActivity(dir).warning, /No activity saved/);
});

test("durations clamp negative clock skew and remain compact for long attempts", () => {
  assert.equal(duration(-100), "0s");
  assert.equal(duration(59000), "59s");
  assert.equal(duration(61000), "1m 1s");
  assert.equal(duration(3661000), "1h 1m");
});
