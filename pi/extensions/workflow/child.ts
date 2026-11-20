import { spawn } from "node:child_process";
import {
  openSync,
  closeSync,
  readSync,
  fstatSync,
  createReadStream,
  mkdirSync,
  statSync,
} from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { check } from "./definitions.ts";
import type { Job } from "./runner.ts";
const local = (file: string) => fileURLToPath(new URL(file, import.meta.url));
export async function finalText(file: string) {
  let pending = "",
    settled = false,
    last;
  for await (const chunk of createReadStream(file, { encoding: "utf8" })) {
    const lines = (pending + chunk).split("\n");
    pending = lines.pop()!;
    for (const line of lines) {
      const e = JSON.parse(line);
      check(typeof e?.type === "string", "Malformed JSONL event");
      if (e.type === "agent_start") {
        settled = false;
        last = undefined;
      }
      if (e.type === "message_end" && e.message.role === "assistant") {
        last = e.message;
        settled = false;
      }
      if (e.type === "agent_settled") settled = e.aborted === false;
    }
  }
  check(!pending, "Unterminated JSONL record");
  check(settled, "Missing normal agent_settled");
  check(
    last?.stopReason === "stop",
    last?.errorMessage ||
      `Incomplete final assistant message: ${last?.stopReason}`,
  );
  const text = last.content
    .filter((p) => p.type === "text")
    .map((p) => p.text)
    .join("\n");
  check(text.trim(), "Empty final assistant text");
  return text;
}
export async function execute(job: Job, command = "pi") {
  const { dir, node, signal } = job,
    session = join(dir, "sessions"),
    log = join(dir, "events.jsonl");
  check(
    statSync(job.cwd).isDirectory(),
    `Unavailable working directory: ${job.cwd}`,
  );
  mkdirSync(session, { mode: 0o700 });
  const args = [
    "--mode",
    "json",
    "-p",
    "--session-dir",
    session,
    "--model",
    node.model,
    "--thinking",
    node.thinking,
    // An explicit CLI selection prevents late MCP registrations from becoming
    // direct tools after bootstrap. An empty list means no direct tools.
    "--tools",
    node.tools.join(","),
    "-e",
    local("child-bootstrap.ts"),
  ];
  if (node.skillFile) args.push("--no-skills", "--skill", node.skillFile);
  const fds: number[] = [];
  try {
    for (const [file, flag] of [
      ["input.md", "r"],
      ["events.jsonl", "wx"],
      ["stderr.log", "wx+"],
    ])
      fds.push(openSync(join(dir, file), flag, 0o600));
    signal.throwIfAborted();
    const proc = spawn("node", [local("supervise.mjs"), command, ...args], {
      cwd: job.cwd,
      detached: true,
      env: {
        ...process.env,
        PI_WORKFLOW_CHILD: "1",
        PI_WORKFLOW_SETTINGS: JSON.stringify({
          model: node.model,
          tools: node.tools,
          thinking: node.thinking,
          skillFile: node.skillFile,
          skillHash: node.skillHash,
        }),
      },
      stdio: [...fds, "pipe", job.lockFd],
    });
    const closed = new Promise<number | null>((resolve, reject) => {
      proc.once("error", reject);
      proc.once("close", resolve);
    });
    const stop = () => proc.stdio[3]?.destroy();
    signal.addEventListener("abort", stop, { once: true });
    try {
      if (proc.pid) job.started(proc.pid);
      const code = await closed;
      signal.throwIfAborted();
      if (code !== 0) {
        const size = fstatSync(fds[2]).size,
          b = Buffer.alloc(Math.min(size, 4096));
        readSync(fds[2], b, 0, b.length, size - b.length);
        throw Error(`Child exited ${code}: ${b.toString().trim()}. See ${dir}`);
      }
      return await finalText(log);
    } finally {
      signal.removeEventListener("abort", stop);
      stop();
      await closed;
    }
  } finally {
    fds.forEach((fd) => closeSync(fd));
  }
}
