import {
  closeSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  writeFileSync,
  readdirSync,
  rmSync,
} from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { safe, check, hash } from "./definitions.ts";
import type { Graph, Resolved, State } from "./types.ts";

export const isTerminal = (status: State["status"]) =>
  status === "succeeded" || status === "cancelled" || status === "incomplete";

export function atomic(file: string, data: string) {
  const tmp = file + "." + randomUUID() + ".tmp";
  try {
    writeFileSync(tmp, data, { mode: 0o600, flag: "wx", flush: true });
    renameSync(tmp, file);
  } finally {
    rmSync(tmp, { force: true });
  }
}
export function identity(pid: number) {
  const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
  return { pid, start: stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19] };
}
export function lock(dir: string) {
  // flock(1) locks our inherited open file description. No stale lock unlink race.
  const fd = openSync(join(dir, "lock"), "a+", 0o600);
  try {
    const r = spawnSync("flock", ["-n", "3"], {
      stdio: ["ignore", "ignore", "pipe", fd],
    });
    if (r.error) throw r.error;
    check(r.status === 0, "Run has a live owner or draining workers");
    atomic(join(dir, "owner.json"), JSON.stringify(identity(process.pid)));
    return fd;
  } catch (e) {
    closeSync(fd);
    throw e;
  }
}
export function runDir(root: string, id: string) {
  check(safe(id), "Invalid run ID");
  return join(root, id);
}
export function save(dir: string, s: State) {
  atomic(join(dir, "state.json"), JSON.stringify(s, null, 2));
}
export function create(
  root: string,
  graph: Graph,
  task: string,
  cwd: string,
  approveEach: boolean,
) {
  const id = randomUUID(),
    dir = runDir(root, id);
  mkdirSync(root, { recursive: true, mode: 0o700 });
  mkdirSync(dir, { mode: 0o700 });
  const s: State = {
    version: 1,
    id,
    cwd,
    graph,
    task,
    approveEach,
    status: "paused",
    nodes: Object.fromEntries(
      graph.nodes.map((n) => [n.id, { status: "pending", attempts: [] }]),
    ),
  };
  save(dir, s);
  return id;
}
export function loadState(dir: string): State {
  const s = JSON.parse(readFileSync(join(dir, "state.json"), "utf8"));
  check(s.version === 1, "Unsupported workflow state version");
  return s;
}
export function recover(dir: string, s: State) {
  for (const [id, n] of Object.entries(s.nodes)) {
    if (n.status === "running") {
      const a = n.attempts.at(-1)!;
      if (a.worker) {
        try {
          check(
            identity(a.worker.pid).start !== a.worker.start,
            `Worker for ${id} is still alive`,
          );
        } catch (e) {
          if (e.code !== "ENOENT") throw e;
        }
      }
      n.status = "interrupted";
      a.error =
        "Owner stopped before committing success; inspect side effects before retry.";
    }
  }
  save(dir, s);
}
export function selectedCwd(s: State, n: Resolved) {
  if (n.cwdFrom === undefined) return s.cwd;
  const producer = s.nodes[n.cwdFrom];
  return producer?.status === "succeeded" ? producer.exportedCwd : undefined;
}
export function output(dir: string, s: State, id: string) {
  const n = s.nodes[id];
  check(n.status === "succeeded" && n.output, `Missing success: ${id}`);
  const data = readFileSync(join(dir, n.output));
  check(hash(data) === n.attempts.at(-1)?.outputHash, `Changed output: ${id}`);
  return data.toString("utf8");
}
export function runs(root: string) {
  try {
    return readdirSync(root, { withFileTypes: true })
      .filter((e) => e.isDirectory() && safe(e.name))
      .map((e) => e.name);
  } catch (e) {
    if (e.code === "ENOENT") return [];
    throw e;
  }
}
