import { mkdirSync, readdirSync, readFileSync, closeSync, statSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import {
  atomic,
  identity,
  isTerminal,
  lock,
  loadState,
  recover,
  output,
  save,
  selectedCwd,
} from "./state.ts";
import { hash, check } from "./definitions.ts";
import type {
  CallbackContext, CallbackResult, Resolved, ResolvedAgent, ResolvedCallback, State,
} from "./types.ts";

export type Job = {
  dir: string;
  cwd: string;
  node: ResolvedAgent;
  forkSession?: string;
  prompt: string;
  signal: AbortSignal;
  lockFd: number;
  started: (pid: number) => void;
};
export type Ports = {
  execute: (job: Job) => Promise<string>;
  callback?: (name: string, node: ResolvedCallback, ctx: CallbackContext) => CallbackResult | Promise<CallbackResult>;
  approve?: (
    nodes: Resolved[],
    s: State,
    signal: AbortSignal,
  ) => Promise<string | undefined>;
  notify?: (s: State, error?: string) => void;
};
function checkDirectory(cwd: unknown, label: string): asserts cwd is string {
  const path = typeof cwd === "string" ? JSON.stringify(cwd) : "(not a string)";
  check(typeof cwd === "string" && isAbsolute(cwd),
    `${label}: expected an absolute directory path, got ${path}`);
  try {
    check(statSync(cwd, { throwIfNoEntry: false })?.isDirectory(),
      "does not exist or is not a directory");
  } catch (e) {
    throw Error(`${label}: ${path}: ${e instanceof Error ? e.message : e}`);
  }
}
function sourceSession(dir: string, s: State, id: string) {
  const source = s.nodes[id];
  check(source.status === "succeeded" && source.output, `sessionFrom ${id}: no successful attempt`);
  const sessions = join(dir, dirname(source.output), "sessions");
  const files = readdirSync(sessions, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".jsonl"));
  check(files.length === 1, `sessionFrom ${id}: expected one session in ${sessions}, found ${files.length}`);
  return join(sessions, files[0].name);
}
export class Runner {
  dir: string;
  ports: Ports;
  fd: number;
  s: State;
  done: Promise<void>;
  finish!: () => void;
  active = new Map<string, AbortController>();
  dialog?: AbortController;
  closed = false;
  fatal?: string;
  constructor(dir: string, ports: Ports) {
    this.dir = dir;
    this.ports = ports;
    this.fd = lock(dir);
    try {
      this.s = loadState(dir);
      recover(dir, this.s);
    } catch (e) {
      closeSync(this.fd);
      throw e;
    }
    this.done = new Promise((r) => (this.finish = r));
  }
  checkpoint() {
    save(this.dir, this.s);
    this.notify();
  }
  notify(error?: string) {
    // A closing UI must not strand the lock or prevent worker cleanup.
    try {
      this.ports.notify?.(this.s, error);
    } catch {
      /* state remains authoritative */
    }
  }
  close() {
    if (!this.closed) {
      this.closed = true;
      closeSync(this.fd);
      this.finish();
    }
  }
  start(retry?: string) {
    try {
      check(!isTerminal(this.s.status), "Run is terminal");
      if (retry) {
        const n = this.s.nodes[retry];
        check(
          n && ["failed", "interrupted"].includes(n.status),
          "Retry requires failed/interrupted node",
        );
        n.status = "pending";
      }
      this.s.status = "active";
      this.checkpoint();
      this.tick();
    } catch (e) {
      this.close();
      throw e;
    }
  }
  stop(mode: "paused" | "cancelled", terminate = false) {
    if (this.closed) return;
    if (this.s.status === "cancelled") mode = "cancelled";
    this.s.status = mode;
    this.dialog?.abort();
    this.dialog = undefined;
    if (terminate || mode === "cancelled")
      for (const c of this.active.values()) c.abort();
    if (mode === "cancelled")
      for (const n of Object.values(this.s.nodes))
        if (
          !["succeeded", "failed", "interrupted", "running", "skipped"].includes(n.status)
        )
          n.status = "cancelled";
    this.persist();
    this.tick();
  }
  persist() {
    try {
      this.checkpoint();
    } catch (e) {
      this.fail(e);
    }
  }
  fail(e: unknown) {
    this.fatal = String(e);
    this.notify(this.fatal);
    this.dialog?.abort();
    for (const c of this.active.values()) c.abort();
  }
  tick() {
    if (this.closed) return;
    try {
      this.schedule();
    } catch (e) {
      this.fail(e);
      if (!this.active.size) this.close();
    }
  }
  skipUnreachable() {
    const { nodes, graph } = this.s;
    let any = false, changed: boolean;
    // Definitions need not be listed in dependency order.
    do {
      changed = false;
      for (const { id, dependsOn, when } of graph.nodes) {
        const r = nodes[id];
        if (r.status !== "pending") continue;
        const source = when && nodes[when.source];
        const skipped = dependsOn.find((dep) => nodes[dep].status === "skipped");
        if (when && source?.status === "succeeded" && source.verdict !== when.verdict) {
          r.skipReason = `${when.source} returned ${source.verdict}; requires ${when.verdict}`;
        } else if (skipped) {
          r.skipReason = `Dependency ${skipped} was skipped`;
        } else {
          continue;
        }
        r.status = "skipped";
        any = changed = true;
      }
    } while (changed);
    if (any) this.checkpoint();
  }
  outcome(): "blocked" | "incomplete" | "succeeded" {
    const { nodes, graph } = this.s;
    if (Object.values(nodes).some((n) => n.status !== "succeeded" && n.status !== "skipped"))
      return "blocked";
    return graph.nodes.some(({ id, verdicts }) => {
      const verdict = nodes[id].verdict;
      return verdict !== undefined && verdicts?.[verdict] === "incomplete";
    }) ? "incomplete" : "succeeded";
  }
  schedule() {
    const s = this.s;
    if (!this.fatal && (s.status === "active" || s.status === "paused")) {
      this.skipUnreachable();
      if (s.status === "paused" && !this.active.size) {
        const outcome = this.outcome();
        if (outcome !== "blocked") {
          s.status = outcome;
          this.checkpoint();
        }
      }
    }
    if (s.status !== "active" || this.fatal) {
      if (!this.active.size) this.close();
      return;
    }
    const ready = s.graph.nodes.filter(
      (n) =>
        ["pending", "approved", "awaiting-approval"].includes(
          s.nodes[n.id].status,
        ) && n.dependsOn.every((id) => s.nodes[id].status === "succeeded"),
    );
    const gated = ready.filter(
      (n) =>
        s.nodes[n.id].status !== "approved" &&
        (s.approveEach || n.approval === "manual"),
    );
    for (const n of ready) {
      if (this.active.size >= s.graph.maxConcurrency) break;
      if (!gated.includes(n)) this.launch(n);
    }
    if (gated.length && !this.dialog) {
      for (const n of gated) {
        const r = s.nodes[n.id];
        if (r.status === "pending")
          r.attempts.push({ number: r.attempts.length + 1 });
        r.status = "awaiting-approval";
      }
      this.checkpoint();
      if (!this.ports.approve) {
        this.stop("paused");
        return;
      }
      const dialog = (this.dialog = new AbortController());
      Promise.resolve()
        .then(() =>
          dialog.signal.aborted
            ? undefined
            : this.ports.approve!(gated, s, dialog.signal),
        )
        .catch(() => undefined)
        .then((answer) => {
          if (dialog.signal.aborted || this.closed || this.fatal) return;
          this.dialog = undefined;
          for (const n of gated)
            s.nodes[n.id].attempts.at(-1)!.decision =
              answer === "approve"
                ? "approve"
                : answer === "cancel"
                  ? "cancel"
                  : "pause";
          if (answer !== "approve") {
            this.stop(answer === "cancel" ? "cancelled" : "paused");
            return;
          }
          for (const n of gated) {
            const r = s.nodes[n.id];
            r.status = "approved";
            r.attempts.at(-1)!.approved = true;
          }
          this.persist();
          this.tick();
        });
    }
    if (!ready.length && !this.active.size && !this.dialog) {
      s.status = this.outcome();
      this.checkpoint();
      this.close();
    }
  }
  launch(n: Resolved) {
    const s = this.s,
      r = s.nodes[n.id];
    if (r.status !== "approved")
      r.attempts.push({ number: r.attempts.length + 1 });
    const a = r.attempts.at(-1)!,
      rel = join(n.id, `attempt-${a.number}`),
      dir = join(this.dir, rel);
    r.status = "running";
    this.checkpoint();
    const c = new AbortController();
    this.active.set(n.id, c);
    Promise.resolve()
      .then(async () => {
        c.signal.throwIfAborted();
        mkdirSync(dir, { recursive: true, mode: 0o700 });
        let instruction: string[] = [];
        if (!("callback" in n)) {
          if (n.skillFile)
            check(
              hash(readFileSync(n.skillFile)) === n.skillHash,
              `Skill changed: ${n.skillFile}; start a new run`,
            );
          instruction = ["prompt" in n.instruction
            ? `# Instruction\n${n.instruction.prompt}`
            : `/skill:${n.instruction.skill} `];
        }
        const inputs = Object.freeze(Object.fromEntries(
          n.dependsOn.map((id) => [id, output(this.dir, s, id)]),
        ));
        const prompt = [
          ...instruction,
          `# Original task\n${s.task}`,
          ...n.dependsOn.map((id) => `# Dependency: ${id}\n${inputs[id]}`),
        ].join("\n\n");
        check(
          Buffer.byteLength(prompt) <= 1024 * 1024,
          "Input exceeds 1 MiB; reduce task or dependency outputs",
        );
        atomic(join(dir, "input.md"), prompt);
        const cwd = selectedCwd(s, n);
        check(cwd !== undefined, `cwdFrom ${n.cwdFrom}: no directory was published`);
        if (n.cwdFrom !== undefined) checkDirectory(cwd, `cwdFrom ${n.cwdFrom}`);
        const { signal } = c;
        let result: CallbackResult;
        if ("callback" in n) {
          check(this.ports.callback, "No workflow callback executor");
          result = await this.ports.callback(s.graph.name, n, { cwd, task: s.task, inputs, signal });
        } else {
          result = await this.ports.execute({
            dir,
            cwd,
            node: n,
            forkSession: n.sessionFrom && sourceSession(this.dir, s, n.sessionFrom),
            prompt,
            signal,
            lockFd: this.fd,
            started: (pid) => {
              a.worker = identity(pid);
              this.checkpoint();
            },
          });
        }
        signal.throwIfAborted();
        const handoff = "callback" in n && result && typeof result === "object" ? result : undefined;
        const report = handoff ? handoff.report : result;
        check(typeof report === "string", "Expected final text to be a string");
        check(report.trim(), "Empty final text");
        atomic(join(dir, "output.md"), report);
        const firstLine = report.split(/\r?\n/, 1)[0];
        if (n.requiredFirstLine !== undefined) {
          check(firstLine === n.requiredFirstLine,
            `Review gate did not return ${JSON.stringify(n.requiredFirstLine)}; see ${join(dir, "output.md")}`);
        }
        if (n.verdicts) {
          check(Object.hasOwn(n.verdicts, firstLine),
            `Expected verdict ${Object.keys(n.verdicts).join(", ")}; got ${JSON.stringify(firstLine.slice(0, 100))}; see ${join(dir, "output.md")}`);
        }
        const exportedCwd = handoff?.cwd;
        if (handoff) checkDirectory(exportedCwd, `${n.id} callback cwd`);
        a.outputHash = hash(report);
        r.output = join(rel, "output.md");
        if (exportedCwd !== undefined) r.exportedCwd = exportedCwd;
        if (n.verdicts) r.verdict = firstLine;
        r.status = "succeeded";
      })
      .catch((e) => {
        r.status = c.signal.aborted
          ? s.status === "cancelled"
            ? "cancelled"
            : "interrupted"
          : "failed";
        a.error = String(e).slice(-4096);
      })
      .finally(() => {
        this.active.delete(n.id);
        this.persist();
        this.tick();
      });
  }
}
