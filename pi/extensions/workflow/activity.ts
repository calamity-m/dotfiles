import {
  closeSync, constants, fstatSync, lstatSync, openSync, readSync, renameSync, writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";

const limit = 64 * 1024;
const recentLimit = 8;
type Tool = { id: string; label: string; startedAt?: number; output?: string };
type Notice = { at?: number; text: string };
export type Activity = {
  version: 1;
  startedAt?: number;
  updatedAt?: number;
  finishedAt?: number;
  phase: string;
  tools: Tool[];
  approvals: { id: string; label: string }[];
  recent: Notice[];
  assistant: string;
};

export function clean(text: string) {
  return stripVTControlCharacters(text).replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, "");
}
export function short(value: unknown, max = 300) {
  const text = typeof value === "string" ? clean(value).replace(/\s+/g, " ").trim() : "";
  return text.length > max ? text.slice(0, max - 1) + "…" : text;
}
function text(result: any) {
  return short(result?.content?.filter((part: any) => part.type === "text").map((part: any) => part.text).join(" "));
}
function toolLabel(event: any) {
  const args = event.args;
  const detail = args?.command ?? args?.path ?? args?.pattern ?? args?.code;
  return short(`${short(event.toolName, 80)}${detail ? `: ${short(detail, 500)}` : ""}`, 600);
}

// Only summaries are retained: never thinking text, full tool output, or images.
export class ActivityTracker {
  readonly value: Activity;
  constructor(startedAt?: number) {
    this.value = { version: 1, startedAt, phase: "Starting worker", tools: [], approvals: [], recent: [], assistant: "" };
  }
  record(event: any, at?: number) {
    const s = this.value;
    s.updatedAt = at;
    const notice = (value: string) => {
      s.recent.push({ at, text: short(value, 700) });
      s.recent = s.recent.slice(-recentLimit);
    };
    switch (event.type) {
      case "agent_start":
      case "turn_start":
        s.phase = "Waiting for model";
        break;
      case "message_start":
        if (event.message?.role === "assistant") {
          s.phase = "Waiting for model";
          s.assistant = "";
        }
        break;
      case "message_update": {
        const update = event.assistantMessageEvent;
        if (update?.type?.startsWith("thinking_")) s.phase = "Model thinking";
        if (update?.type?.startsWith("toolcall_")) s.phase = "Preparing tool call";
        if (update?.type === "text_delta") {
          s.phase = "Model responding";
          s.assistant = clean(s.assistant + update.delta).slice(-1000);
        }
        break;
      }
      case "message_end":
        if (event.message?.role === "assistant") {
          s.assistant = text(event.message);
          if (event.message.errorMessage) notice(`Model error: ${event.message.errorMessage}`);
        }
        break;
      case "tool_execution_start":
        s.tools = s.tools.filter((tool) => tool.id !== event.toolCallId);
        s.tools.push({ id: event.toolCallId, label: toolLabel(event), startedAt: at });
        s.tools = s.tools.slice(-16);
        notice(`Started ${toolLabel(event)}`);
        break;
      case "tool_execution_update": {
        let tool = s.tools.find((tool) => tool.id === event.toolCallId);
        if (!tool) {
          // A legacy log suffix may begin after this tool's start record.
          tool = { id: event.toolCallId, label: toolLabel(event) };
          s.tools.push(tool);
          s.tools = s.tools.slice(-16);
        }
        tool.output = text(event.partialResult);
        break;
      }
      case "tool_execution_end": {
        const tool = s.tools.find((tool) => tool.id === event.toolCallId);
        s.tools = s.tools.filter((tool) => tool.id !== event.toolCallId);
        s.phase = "Waiting for model";
        notice(`${event.isError ? "ERROR" : "Finished"} ${tool?.label ?? short(event.toolName)}${text(event.result) ? ` — ${text(event.result)}` : ""}`);
        break;
      }
      case "extension_ui_request":
        if (["select", "confirm", "input", "editor"].includes(event.method)) {
          s.approvals.push({ id: event.id, label: short(event.title || event.method) });
          s.approvals = s.approvals.slice(-16);
          notice(`Waiting for user: ${short(event.title || event.method)}`);
        }
        break;
      case "workflow_ui_response":
        s.approvals = s.approvals.filter((request) => request.id !== event.id);
        notice(event.cancelled ? "User prompt denied/cancelled" : `User prompt answered: ${short(event.value) || String(event.confirmed)}`);
        break;
      case "auto_retry_start":
      case "summarization_retry_scheduled":
        s.phase = `Retry ${event.attempt}/${event.maxAttempts ?? "?"}`;
        notice(`${s.phase}: ${short(event.errorMessage)}`);
        break;
      case "auto_retry_end":
        s.phase = "Waiting for model";
        if (event.finalError) notice(`Retry failed: ${short(event.finalError)}`);
        break;
      case "compaction_start":
      case "summarization_retry_attempt_start":
        s.phase = "Compacting context";
        break;
      case "compaction_end":
        s.phase = "Waiting for model";
        if (event.errorMessage) notice(`Compaction failed: ${short(event.errorMessage)}`);
        break;
      case "agent_settled":
        s.phase = event.aborted ? "Agent aborted" : "Agent settled; saving report";
        s.tools = [];
        s.approvals = [];
        notice(s.phase);
    }
  }
}

export function trackActivity(dir: string) {
  const tracker = new ActivityTracker(Date.now());
  const file = join(dir, "activity.json");
  let timer: ReturnType<typeof setTimeout> | undefined;
  let disabled = false;
  function flush() {
    timer = undefined;
    if (disabled) return;
    try {
      writeFileSync(file + ".tmp", JSON.stringify(tracker.value), {
        mode: 0o600, flag: "wx",
      });
      renameSync(file + ".tmp", file);
    } catch {
      disabled = true; // Observability must not fail a worker or its approval transport.
    }
  }
  flush();
  return {
    record(event: unknown) {
      if (disabled) return;
      try {
        tracker.record(event, Date.now());
      } catch {
        disabled = true;
        return;
      }
      if (!timer) {
        timer = setTimeout(flush, 1_000);
        timer.unref();
      }
    },
    close() {
      if (timer) clearTimeout(timer);
      tracker.value.finishedAt = Date.now();
      flush();
    },
  };
}

export function readArtifact(file: string, tail = false, max = limit) {
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) throw Error("Artifact is not a regular file");
    const start = tail ? Math.max(0, stat.size - max) : 0;
    const buffer = Buffer.alloc(Math.min(max, stat.size - start));
    let bytes = 0;
    while (bytes < buffer.length) {
      const n = readSync(fd, buffer, bytes, buffer.length - bytes, start + bytes);
      if (!n) break;
      bytes += n;
    }
    return { text: buffer.subarray(0, bytes).toString("utf8"), truncated: stat.size > max, updatedAt: stat.mtimeMs };
  } finally {
    closeSync(fd);
  }
}

export function readActivity(dir: string): { activity?: Activity; warning?: string } {
  try {
    const data = readArtifact(join(dir, "activity.json"));
    const s = JSON.parse(data.text);
    const time = (value: unknown) => value === undefined || (typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 8.64e15);
    if (data.truncated || s.version !== 1 || typeof s.phase !== "string" || typeof s.assistant !== "string" ||
      ![s.startedAt, s.updatedAt, s.finishedAt].every(time) ||
      !Array.isArray(s.tools) || s.tools.length > 16 || !s.tools.every((t: Tool) => t && typeof t.label === "string" && time(t.startedAt) && (t.output === undefined || typeof t.output === "string")) ||
      !Array.isArray(s.approvals) || s.approvals.length > 16 || !s.approvals.every((r: { label: string }) => r && typeof r.label === "string") ||
      !Array.isArray(s.recent) || s.recent.length > recentLimit || !s.recent.every((r: Notice) => r && typeof r.text === "string" && time(r.at))) throw Error("Invalid activity snapshot");
    try {
      if (lstatSync(join(dir, "events.jsonl")).mtimeMs > (s.updatedAt ?? s.startedAt ?? 0) + 2_000) {
        throw Error("Activity snapshot is behind the event log");
      }
    } catch (e) {
      if (e.code !== "ENOENT") throw e;
    }
    return { activity: s };
  } catch {
    // Already-running/older workers have no snapshot. Inspect only a bounded,
    // complete-record log suffix, and explicitly disclose its missing history.
    try {
      const data = readArtifact(join(dir, "events.jsonl"), true);
      const lines = data.text.split("\n");
      if (data.truncated) lines.shift();
      lines.pop(); // A writer may still be appending the last record.
      const tracker = new ActivityTracker();
      for (const line of lines) {
        try { tracker.record(JSON.parse(line)); } catch { /* Skip damaged records. */ }
      }
      tracker.value.updatedAt = data.updatedAt;
      return { activity: tracker.value, warning: "Log preview only; age uses log modification time. Elapsed time and earlier activity may be unavailable." };
    } catch {
      return { warning: "No activity saved yet. Inspect events.jsonl and stderr.log." };
    }
  }
}

export function duration(ms: number) {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
  return `${Math.floor(seconds / 3600)}h ${Math.floor(seconds % 3600 / 60)}m`;
}
export function activitySummary(s: Activity, now = Date.now()) {
  const phase = s.approvals.length ? `Waiting for user: ${short(s.approvals[0].label)}`
    : s.tools.length ? s.tools.map((tool) => short(tool.label, 100)).join(" | ") : short(s.phase);
  return [s.startedAt !== undefined && `${duration((s.finishedAt ?? now) - s.startedAt)} elapsed`, phase,
    s.updatedAt !== undefined && `last event ${duration(now - s.updatedAt)} ago`].filter(Boolean).join(" · ");
}

export function activityReport(dir: string, status: string) {
  const { activity: s, warning } = readActivity(dir);
  const lines = [`Status: ${status}`, s && activitySummary(s), warning];
  if (s) {
    if (s.finishedAt && status === "running") lines.push("Worker exited; waiting for workflow state update.");
    for (const tool of s.tools) {
      const label = status === "running" && !s.finishedAt ? "Tool" : "Last observed tool";
      lines.push(`${label}: ${short(tool.label, 600)}${tool.startedAt !== undefined ? ` (${duration((s.finishedAt ?? Date.now()) - tool.startedAt)})` : ""}`);
      if (tool.output) lines.push(`Latest output: ${short(tool.output)}`);
    }
    if (s.assistant) lines.push(`Latest assistant text: ${short(s.assistant, 1000)}`);
    if (s.recent.length) lines.push("", "Recent activity:", ...s.recent.map((entry) =>
      `${entry.at !== undefined ? `${new Date(entry.at).toISOString().slice(11, 19)} ` : ""}${short(entry.text, 700)}`));
  }
  try {
    const stderr = clean(readArtifact(join(dir, "stderr.log"), true, 4096).text).trim();
    if (stderr) lines.push("", "Recent stderr:", stderr);
  } catch { /* No diagnostics yet. */ }
  lines.push("", `Artifacts: ${dir}`);
  // A code fence keeps commands/results from being interpreted as report Markdown.
  const body = lines.filter((line) => line !== undefined && line !== false).join("\n");
  const fence = "`".repeat(Math.max(3, ...[...body.matchAll(/`+/g)].map(([run]) => run.length + 1)));
  return `${fence}\n${body}\n${fence}`;
}
