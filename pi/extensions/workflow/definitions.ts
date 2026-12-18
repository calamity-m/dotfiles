import { readdirSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createHash } from "node:crypto";
import type { Graph, Resolved, Settings, WorkflowDefinition } from "./types.ts";

export function check(value: unknown, message: string): asserts value {
  if (!value) throw Error(message);
}
export const safe = (s: unknown): s is string =>
  typeof s === "string" &&
  /^[a-z0-9][a-z0-9_-]{0,79}$/.test(s) &&
  !(s in Object.prototype);
export const hash = (data: string | Buffer) =>
  createHash("sha256").update(data).digest("hex");
export function discover(dir: string) {
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((f) => f.isFile() && f.name.endsWith(".ts"))
      .map((f) => f.name.slice(0, -3))
      .filter(safe)
      .sort();
  } catch (e) {
    if (e.code === "ENOENT") return [];
    throw e;
  }
}
export async function load(dir: string, name: string, expectedHash?: string) {
  check(discover(dir).includes(name), `Unknown workflow: ${name}`);
  const file = join(dir, name + ".ts");
  const definitionHash = hash(readFileSync(file));
  // Best-effort drift check: the importer reads the path separately.
  check(expectedHash === undefined || definitionHash === expectedHash,
    `Workflow definition changed: ${file}`);
  const { default: definition } = await import(pathToFileURL(file).href + "?v=" + definitionHash);
  return { definition: definition as WorkflowDefinition, definitionHash };
}
const nonempty = (v: unknown) => typeof v === "string" && !!v.trim();
const list = (v: unknown): v is string[] =>
  Array.isArray(v) && v.every(nonempty) && new Set(v).size === v.length;
export function resolve(
  d: WorkflowDefinition,
  name: string,
  defaults: Settings,
  skills: { name: string; filePath: string }[],
  definitionHash?: string,
): Graph {
  check(
    safe(name) && d?.name === name,
    "Workflow name must match the safe filename",
  );
  const maxConcurrency = d.maxConcurrency === undefined ? 3 : d.maxConcurrency;
  check(
    Number.isSafeInteger(maxConcurrency) && maxConcurrency > 0,
    "Invalid maxConcurrency",
  );
  check(Array.isArray(d.nodes) && d.nodes.length, "Expected nonempty nodes");
  check(
    d.description === undefined || typeof d.description === "string",
    "Invalid workflow description",
  );
  const unresolved = d.nodes.filter(
    (n) =>
      n?.run === undefined && typeof n?.instruction?.unresolved === "string" &&
      n.instruction.unresolved.trim(),
  );
  if (unresolved.length)
    throw Error(
      "Unresolved instructions:\n" +
        unresolved
          .map((n) => `${n.id}: ${n.instruction?.unresolved}`)
          .join("\n"),
    );
  const ids = new Set(d.nodes.map((n) => n?.id));
  check(
    ids.size === d.nodes.length && [...ids].every(safe),
    "Duplicate or unsafe node ID",
  );
  const nodes = d.nodes.map((n): Resolved => {
    const dependsOn = n.dependsOn === undefined ? [] : n.dependsOn;
    check(
      list(dependsOn) && dependsOn.every((id) => ids.has(id) && id !== n.id),
      `${n.id}: invalid dependencies`,
    );
    check(
      n.approval === undefined || ["auto", "manual"].includes(n.approval),
      `${n.id}: invalid approval`,
    );
    check(
      n.requiredFirstLine === undefined ||
        (typeof n.requiredFirstLine === "string" && !!n.requiredFirstLine.trim() && !/[\r\n]/.test(n.requiredFirstLine)),
      `${n.id}: expected a nonempty single-line requiredFirstLine`,
    );
    if (n.verdicts !== undefined) {
      check(
        n.requiredFirstLine === undefined && n.verdicts &&
          typeof n.verdicts === "object" && !Array.isArray(n.verdicts) &&
          Object.keys(n.verdicts).length > 0 &&
          Object.entries(n.verdicts).every(([verdict, effect]) =>
            /^[A-Z][A-Z0-9_-]*$/.test(verdict) && ["ok", "incomplete"].includes(effect),
          ),
        `${n.id}: invalid verdicts (use uppercase tokens, without requiredFirstLine)`,
      );
    }
    if (n.when !== undefined) {
      check(
        n.when && dependsOn.includes(n.when.source) && typeof n.when.verdict === "string",
        `${n.id}: when must refer to a direct dependency and declare a verdict`,
      );
    }
    if (n.cwdFrom !== undefined) {
      check(typeof n.cwdFrom === "string" && dependsOn.includes(n.cwdFrom),
        `${n.id}: cwdFrom must name a direct dependency`);
    }
    const shared = {
      id: n.id,
      dependsOn,
      cwdFrom: n.cwdFrom,
      approval: n.approval ?? ("auto" as const),
      requiredFirstLine: n.requiredFirstLine,
      verdicts: n.verdicts,
      when: n.when,
    };
    check((n.instruction === undefined) !== (n.run === undefined),
      `${n.id}: expected exactly one of instruction or run`);
    if (n.run !== undefined) {
      check(n.sessionFrom === undefined, `${n.id}: sessionFrom is agent-only`);
      check(typeof n.run === "function", `${n.id}: run must be a function`);
      check(n.model === undefined && n.thinking === undefined && n.tools === undefined,
        `${n.id}: model, thinking, and tools are agent-only`);
      check(typeof definitionHash === "string" && /^[a-f0-9]{64}$/.test(definitionHash),
        `${n.id}: callback requires a workflow definition hash`);
      return { ...shared, callback: { definitionHash } };
    }
    const i = n.instruction;
    check(
      i &&
        Object.keys(i).length === 1 &&
        ["prompt", "skill", "unresolved"].some(
          (k) => Object.hasOwn(i, k) && nonempty(i[k]),
        ),
      `${n.id}: invalid instruction`,
    );
    const {
      model = defaults.model,
      thinking = defaults.thinking,
      tools = defaults.tools,
    } = n;
    check(
      typeof model === "string" && /^[^\s/]+\/\S+$/.test(model),
      `${n.id}: expected provider/model`,
    );
    check(
      ["off", "minimal", "low", "medium", "high", "xhigh", "max"].includes(
        thinking,
      ),
      `${n.id}: invalid thinking`,
    );
    check(list(tools), `${n.id}: invalid tools`);
    return {
      ...shared,
      instruction: i,
      sessionFrom: n.sessionFrom,
      model,
      thinking,
      tools,
    };
  });
  const byId = new Map(nodes.map((n) => [n.id, n]));
  for (const node of nodes) {
    const { id, cwdFrom, when } = node;
    if ("sessionFrom" in node && node.sessionFrom !== undefined) {
      const source = byId.get(node.sessionFrom);
      check(source && "instruction" in source, `${id}: sessionFrom must name an agent`);
      const ancestors = new Set(node.dependsOn);
      for (const dep of ancestors) {
        if (dep === source.id) break;
        for (const parent of byId.get(dep)!.dependsOn) ancestors.add(parent);
      }
      check(ancestors.has(source.id), `${id}: sessionFrom must name an upstream agent`);
    }
    if (cwdFrom !== undefined) {
      const producer = byId.get(cwdFrom);
      check(producer && "callback" in producer, `${id}: cwdFrom dependency ${cwdFrom} must be a callback`);
    }
    if (!when) continue;
    const verdicts = byId.get(when.source)?.verdicts;
    check(verdicts && Object.hasOwn(verdicts, when.verdict), `${id}: undeclared verdict on ${when.source}`);
  }
  const done = new Set();
  while (done.size < nodes.length) {
    const ready = nodes.filter(
      (n) => !done.has(n.id) && n.dependsOn.every((id) => done.has(id)),
    );
    check(ready.length, "Dependency cycle");
    ready.forEach((n) => done.add(n.id));
  }
  return {
    name,
    description: d.description,
    maxConcurrency,
    nodes: nodes.map((n) => {
      if ("callback" in n || !("skill" in n.instruction)) return n;
      const skill = n.instruction.skill;
      check(/^[\w-]+$/.test(skill), `Invalid skill name: ${skill}`);
      const matches = skills.filter((s) => s.name === skill);
      check(
        matches.length === 1,
        `Missing or ambiguous loaded skill: ${skill}`,
      );
      const skillFile = realpathSync(matches[0].filePath);
      return { ...n, skillFile, skillHash: hash(readFileSync(skillFile)) };
    }),
  };
}
