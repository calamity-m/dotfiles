import {
  closeSync, constants, fstatSync, openSync, readSync, statSync,
} from "node:fs";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { safe } from "./definitions.ts";
import { loadState, runDir, runs } from "./state.ts";
import type { Resolved, State } from "./types.ts";
import type { DetailRow } from "./run-detail.ts";
import { activityReport, activitySummary, readActivity } from "./activity.ts";

const historyLimit = 20;
const reportLimit = 64 * 1024;
const runningCallback = "Running local TypeScript";
type Action = { op: "resume" | "retry"; id: string; node?: string };
type Choice = { step: string } | { action: Action };

function clean(text: string) {
  return stripVTControlCharacters(text).replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, "");
}

function short(text: string, limit: number) {
  const line = clean(text).replace(/\s+/g, " ").trim();
  return line.length > limit ? line.slice(0, limit - 1) + "…" : line;
}

function recentRuns(root: string, current?: string) {
  return runs(root)
    .flatMap((id) => {
      try {
        return [{ id, modified: statSync(join(runDir(root, id), "state.json")).mtimeMs }];
      } catch {
        return []; // A new or deleted run may not have a state file yet.
      }
    })
    .sort((a, b) =>
      Number(b.id === current) - Number(a.id === current) ||
      b.modified - a.modified || a.id.localeCompare(b.id),
    )
    .slice(0, historyLimit)
    .flatMap(({ id }) => {
      try {
        return [{ id, state: loadState(runDir(root, id)) }];
      } catch {
        return []; // An unreadable snapshot should not hide the other runs.
      }
    });
}

function readReport(file: string) {
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (!fstatSync(fd).isFile()) throw Error("Report is not a regular file");
    const buffer = Buffer.alloc(reportLimit + 1);
    let bytes = 0;
    while (bytes < buffer.length) {
      const n = readSync(fd, buffer, bytes, buffer.length - bytes, null);
      if (!n) break;
      bytes += n;
    }
    const truncated = bytes > reportLimit;
    const data = buffer.subarray(0, Math.min(bytes, reportLimit));
    const text = new TextDecoder().decode(data, { stream: truncated });
    return clean(text) + (truncated ? "\n\n[Report truncated to 64 KiB]" : "");
  } finally {
    closeSync(fd);
  }
}

function stepReport(dir: string, s: State, id: string) {
  const record = s.nodes[id];
  const attempt = record.attempts.at(-1);
  let diagnostic = record.skipReason ?? attempt?.error;
  if (diagnostic) diagnostic = clean(diagnostic);
  let report: string | undefined;
  // A verdict failure saves output.md without setting the node's committed output.
  if (
    ["succeeded", "failed", "interrupted"].includes(record.status) &&
    safe(id) && attempt && Number.isSafeInteger(attempt.number) && attempt.number > 0
  ) {
    try {
      report = readReport(join(dir, id, `attempt-${attempt.number}`, "output.md"));
    } catch (e) {
      if (e.code !== "ENOENT" || record.status === "succeeded") {
        diagnostic = [diagnostic, `Could not read the saved report: ${e.message}`].filter(Boolean).join("\n\n");
      }
    }
  }
  return [diagnostic, report].filter(Boolean).join("\n\n");
}

function attemptDir(dir: string, s: State, id: string) {
  const attempt = s.nodes[id].attempts.at(-1);
  if (safe(id) && attempt && Number.isSafeInteger(attempt.number) && attempt.number > 0) {
    return join(dir, id, `attempt-${attempt.number}`);
  }
}

export function runningDetail(dir: string, s: State, node: Resolved) {
  if (s.nodes[node.id].status !== "running") return;
  if ("callback" in node) return runningCallback;
  const attempt = attemptDir(dir, s, node.id);
  if (!attempt) return;
  const { activity, warning } = readActivity(attempt);
  return activity ? `${warning ? "Log preview · " : ""}${activitySummary(activity)}` : warning;
}

function runDetail(dir: string, s: State, id: string, busy: boolean) {
  const rows: DetailRow<Choice>[] = s.graph.nodes.map((node) => {
    const { id: step, dependsOn } = node;
    const record = s.nodes[step];
    const waiting = dependsOn.filter((dep) => s.nodes[dep].status !== "succeeded");
    const detail = record.skipReason ?? record.verdict ?? (waiting.length ? `waiting for ${waiting.join(", ")}` : undefined);
    return {
      id: `step:${step}`,
      label: `${step}: ${record.status}${detail ? ` (${detail})` : ""}${record.status === "running" ? ` · ${runningDetail(dir, s, node) ?? "Starting worker"}` : ""}`,
      value: { step },
    };
  });
  if (!busy && ["paused", "blocked"].includes(s.status)) {
    if (s.status === "paused") {
      rows.push({ id: "resume", label: "Resume run", value: { action: { op: "resume", id } } });
    }
    for (const { id: node } of s.graph.nodes) {
      const record = s.nodes[node];
      if (["failed", "interrupted"].includes(record.status)) {
        rows.push({
          id: `retry:${node}:${record.attempts.at(-1)?.number}`,
          label: `Retry ${node}`,
          value: { action: { op: "retry", id, node } },
        });
      }
    }
  }
  const records = Object.values(s.nodes);
  const completed = records.filter((node) => node.status === "succeeded").length;
  const skipped = records.filter((node) => node.status === "skipped").length;
  return {
    title: `${s.graph.name} · ${s.status} · ${completed}/${records.length} steps complete${skipped ? ` · ${skipped} skipped` : ""}`,
    context: [short(s.task, 100), short(s.cwd, 100)],
    rows,
  };
}

export async function browseRuns(
  root: string,
  current: () => { id?: string; busy: boolean },
  ctx: ExtensionCommandContext,
  signal: AbortSignal,
): Promise<Action | undefined> {
  while (!signal.aborted) {
    const session = current();
    const history = recentRuns(root, session.id);
    if (!history.length) {
      ctx.ui.notify("No readable workflow runs", "info");
      return;
    }
    const labels = history.map(({ id, state: s }, i) =>
      `${i + 1}. ${s.graph.name} · ${s.status}${id === session.id ? " (this session)" : ""} · ${short(s.task, 65)}`,
    );
    const pick = await ctx.ui.select("Workflow runs · most recently updated", labels, { signal });
    if (signal.aborted || pick === undefined) return;
    const run = history[labels.indexOf(pick)];
    if (!run) return;
    const dir = runDir(root, run.id);
    const { showRunDetail } = await import("./run-detail.ts");
    const readDetail = () => runDetail(dir, loadState(dir), run.id, current().busy);
    let lastSelected: string | undefined;
    while (!signal.aborted) {
      const selected = await showRunDetail(ctx, readDetail, lastSelected, signal);
      if (signal.aborted) return;
      if (!selected) break;
      if ("action" in selected.value) return selected.value.action;
      lastSelected = selected.id;
      const { step } = selected.value;
      const s = loadState(dir);
      const live = s.nodes[step].status === "running";
      const callback = s.graph.nodes.some((node) => node.id === step && "callback" in node);
      let report = stepReport(dir, s, step);
      const readReport = () => {
        const current = loadState(dir);
        const status = current.nodes[step].status;
        const attempt = !callback && attemptDir(dir, current, step);
        const activity = callback
          ? (status === "running" ? runningCallback : undefined)
          : attempt && activityReport(attempt, status);
        report = [activity, stepReport(dir, current, step)].filter(Boolean).join("\n\n");
        return report;
      };
      const { previewReport } = await import("./report-view.ts");
      if (signal.aborted) return;
      const title = `${s.graph.name} / ${step}`;
      const insert = await previewReport(ctx, title, live ? readReport : report, signal);
      if (insert && !signal.aborted) {
        const draft = ctx.ui.getEditorText();
        ctx.ui.setEditorText(`${draft ? draft + "\n\n" : ""}## Workflow report: ${title}\n\n${report}`);
        return;
      }
    }
  }
}
