import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { promisify } from "node:util";
import type { SessionEntry } from "@earendil-works/pi-coding-agent";

export const sidebarWidth = 28;
export const fits = (width: number) => width - sidebarWidth >= 80;

export function parentLabel(path: string): string {
  const file = basename(path.replaceAll("\\", "/"), ".jsonl");
  const id = file.match(/(?:^|_)([0-9a-f]{8})-[0-9a-f-]{27}$/i);
  return id?.[1] ?? file;
}

export function cacheUsage(branch: SessionEntry[]) {
  let reads = 0;
  let total = 0;
  const recent: number[] = [];
  for (const entry of branch) {
    if (entry.type !== "message" || entry.message.role !== "assistant") continue;
    const { input, cacheRead, cacheWrite } = entry.message.usage;
    const prompt = input + cacheRead + cacheWrite;
    if (!prompt) continue;
    reads += cacheRead;
    total += prompt;
    recent.push(cacheRead / prompt);
    if (recent.length > 16) recent.shift();
  }
  if (!total) return undefined;
  return { reads, total, rate: reads / total, recent };
}

export function tokens(count: number): string {
  if (count < 1000) return String(count);
  const unit = count < 1_000_000 ? 1000 : 1_000_000;
  return `${Number((count / unit).toFixed(1))}${unit === 1000 ? "k" : "M"}`;
}

export function contextUsage(usage: { tokens: number | null; contextWindow: number } | undefined) {
  if (usage?.tokens == null || usage.contextWindow <= 0) return undefined;
  const { tokens: used, contextWindow: limit } = usage;
  return { used, limit, remaining: Math.max(0, limit - used), rate: used / limit };
}

export async function activeProfile(agentDir: string, signal: AbortSignal) {
  try {
    const file = await readFile(join(agentDir, "pi-profiles.json"), { encoding: "utf8", signal });
    const { active, profiles } = JSON.parse(file);
    if (typeof active === "string" && active.trim() && profiles && Object.hasOwn(profiles, active)) {
      return active;
    }
  } catch {
    // The profiles extension and its configuration are optional.
  }
  return undefined;
}

const git = promisify(execFile);

export async function gitStatus(cwd: string, signal: AbortSignal) {
  try {
    const { stdout } = await git("git", [
      "--no-optional-locks", "status", "--porcelain=v2", "--branch", "-z", "--untracked-files=normal",
    ], { cwd, signal, timeout: 5000 });
    const records = stdout.split("\0");
    const header = (key: string) => records.find(line => line.startsWith(key))?.slice(key.length);
    const head = header("# branch.head ");
    const branch = head === "(detached)" ? header("# branch.oid ")?.slice(0, 8) : head;
    if (!branch || branch === "(unknown)") return undefined;
    const dirty = records.some(line => line && !line.startsWith("# "));
    return { branch, state: dirty ? "dirty" : "clean" };
  } catch {
    return undefined;
  }
}
