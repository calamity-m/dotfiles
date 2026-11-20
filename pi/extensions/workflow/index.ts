import {
  getAgentDir,
  type ExtensionAPI,
} from "@earendil-works/pi-coding-agent";
import { join } from "node:path";
import { check, discover, load, resolve } from "./definitions.ts";
import { parse, usage } from "./commands.ts";
import { create, loadState, runDir, runs } from "./state.ts";
import { Runner } from "./runner.ts";
import { execute } from "./child.ts";
import type { State } from "./types.ts";

function describe(s: State, dir: string) {
  return [
    `${s.id} (${s.graph.name}): ${s.status}`,
    ...s.graph.nodes.map((n) => {
      const r = s.nodes[n.id],
        blocked = n.dependsOn.filter(
          (id) => s.nodes[id].status !== "succeeded",
        );
      return `${n.id}: ${r.status}${blocked.length ? " (waiting for " + blocked.join(", ") + ")" : ""} ${r.attempts.at(-1)?.error ?? ""}${r.output ? join(dir, r.output) : ""}`;
    }),
  ].join("\n");
}
export default function workflow(pi: ExtensionAPI) {
  if (process.env.PI_WORKFLOW_CHILD === "1") return;
  const defs = join(getAgentDir(), "workflows"),
    root = join(getAgentDir(), "workflow-runs");
  let active: Runner | undefined,
    ended = false;
  pi.on("session_shutdown", async () => {
    ended = true;
    if (active && !active.closed) {
      active.stop("paused", true);
      await active.done;
    }
  });
  pi.registerCommand("wf", {
    description: usage,
    handler: async (args, ctx) => {
      const tell = (text: string) => ctx.ui.notify(text, "info");
      try {
        const c = parse(args),
          settings = {
            model: ctx.model ? `${ctx.model.provider}/${ctx.model.id}` : "",
            thinking: pi.getThinkingLevel(),
            tools: pi.getActiveTools(),
          };
        const definition = async (name: string) =>
          resolve(
            await load(defs, name),
            name,
            settings,
            ctx.getSystemPromptOptions().skills ?? [],
          );
        if (c.op === "list") {
          const lines = [];
          for (const name of discover(defs)) {
            try {
              const graph = await definition(name);
              lines.push(
                `${name}: ${graph.nodes.length} nodes${graph.description ? " — " + graph.description : ""}`,
              );
            } catch (e) {
              lines.push(`${name}: ${String(e)}`);
            }
          }
          tell(lines.join("\n") || `No workflows in ${defs}`);
          return;
        }
        if (c.op === "status") {
          const ids = c.id ? [c.id] : active ? [active.s.id] : runs(root);
          tell(
            ids
              .map((id) => {
                const dir = runDir(root, id);
                return describe(loadState(dir), dir);
              })
              .join("\n\n") || "No workflow runs",
          );
          return;
        }
        if (
          c.op === "pause" ||
          (c.op === "cancel" &&
            (!c.id || c.id === active?.s.id) &&
            active &&
            !active.closed)
        ) {
          check(active && !active.closed, "No active run");
          active.stop(c.op === "pause" ? "paused" : "cancelled");
          return;
        }
        const graph = c.op === "run" ? await definition(c.name!) : undefined;
        check(!ended, "Session replaced");
        check(!active || active.closed, "Another workflow is active");
        const id = graph
          ? create(root, graph, c.task!, ctx.cwd, !!c.each)
          : (c.id ?? (c.op === "cancel" ? active?.s.id : undefined));
        check(id, "Specify a run ID");
        const dir = runDir(root, id);
        const runner = new Runner(dir, {
          execute,
          approve: ctx.hasUI
            ? async (nodes, s, signal) =>
                ctx.ui.select(
                  "Authorize this batch?\n" +
                    nodes
                      .map(
                        (n) =>
                          `${n.id}: ${n.model}, ${n.thinking}, tools [${n.tools.join(", ")}]\ninputs: ${n.dependsOn.map((id) => join(dir, s.nodes[id].output!)).join(", ") || "(task only)"}`,
                      )
                      .join("\n"),
                  ["approve", "remain paused", "cancel"],
                  { signal },
                )
            : undefined,
          notify: (s, error) => {
            ctx.ui.setStatus(
              "wf",
              `${s.graph.name}: ${s.status} (${Object.values(s.nodes).filter((n) => n.status === "succeeded").length}/${s.graph.nodes.length})`,
            );
            if (error || s.status !== "active") tell(error || describe(s, dir));
          },
        });
        active = runner;
        if (c.op === "cancel") {
          if (["succeeded", "cancelled"].includes(runner.s.status)) {
            runner.close();
            throw Error("Run is terminal");
          }
          runner.stop("cancelled");
        } else {
          runner.start(c.node);
          tell(`Workflow ${id}: ${dir}`);
        }
      } catch (e) {
        ctx.ui.notify(String(e), "error");
      }
    },
  });
}
