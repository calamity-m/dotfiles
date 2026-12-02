import {
  getAgentDir,
  type ExtensionAPI,
  type ExtensionCommandContext,
} from "@earendil-works/pi-coding-agent";
import { join } from "node:path";
import { check, discover, load, resolve } from "./definitions.ts";
import { parse, usage } from "./commands.ts";
import { create, isTerminal, loadState, runDir, runs } from "./state.ts";
import { Runner } from "./runner.ts";
import { execute } from "./child.ts";
import { browseRuns } from "./run-browser.ts";
import type { State } from "./types.ts";

type BrowserResult = ReturnType<typeof browseRuns>;
type Command = ReturnType<typeof parse> | NonNullable<Awaited<BrowserResult>>;

function describe(s: State, dir: string) {
  return [
    `${s.id} (${s.graph.name}): ${s.status}`,
    ...s.graph.nodes.map((n) => {
      const r = s.nodes[n.id],
        blocked = n.dependsOn.filter(
          (id) => s.nodes[id].status !== "succeeded",
        );
      const detail = r.skipReason ?? r.verdict ?? (blocked.length ? `waiting for ${blocked.join(", ")}` : undefined);
      return [`${n.id}: ${r.status}${detail ? ` (${detail})` : ""}`, r.attempts.at(-1)?.error, r.output && join(dir, r.output)].filter(Boolean).join(" ");
    }),
  ].join("\n");
}
export default function workflow(pi: ExtensionAPI) {
  if (process.env.PI_WORKFLOW_CHILD === "1") return;
  const defs = join(getAgentDir(), "workflows"),
    root = join(getAgentDir(), "workflow-runs");
  let active: Runner | undefined,
    browser: { controller: AbortController; done: BrowserResult } | undefined,
    ended = false;
  async function closeBrowser() {
    const open = browser;
    if (open) {
      open.controller.abort();
      await open.done.catch(() => {});
    }
  }
  pi.on("session_shutdown", async () => {
    ended = true;
    browser?.controller.abort();
    if (active && !active.closed) {
      active.stop("paused", true);
      await active.done;
    }
  });
  const handler = (parseArgs: (args: string) => ReturnType<typeof parse>) =>
    async (args: string, ctx: ExtensionCommandContext) => {
      const tell = (text: string) => ctx.ui.notify(text, "info");
      try {
        let c: Command = parseArgs(args);
        const settings = {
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
          if (!c.id && ctx.mode === "tui") {
            check(!ended, "Session replaced");
            check(!browser && !active?.dialog, "A workflow dialog is already open");
            const controller = new AbortController();
            const done = browseRuns(
              root,
              () => ({ id: active?.s.id, busy: !!active && !active.closed }),
              ctx,
              controller.signal,
            );
            browser = { controller, done };
            try {
              const action = await done;
              if (!action) return;
              c = action;
            } finally {
              browser = undefined;
            }
          } else {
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
            ? async (nodes, s, signal) => {
                // Never stack an approval prompt over the run browser.
                await closeBrowser();
                if (ended || signal.aborted) return;
                return ctx.ui.select(
                  "Authorize this batch?\n" +
                    nodes
                      .map(
                        (n) =>
                          `${n.id}: ${n.model}, ${n.thinking}, tools [${n.tools.join(", ")}]\ninputs: ${n.dependsOn.map((id) => join(dir, s.nodes[id].output!)).join(", ") || "(task only)"}`,
                      )
                      .join("\n"),
                  ["approve", "remain paused", "cancel"],
                  { signal },
                );
              }
            : undefined,
          notify: (s, error) => {
            const records = Object.values(s.nodes);
            const complete = records.filter((n) => n.status === "succeeded").length;
            const skipped = records.filter((n) => n.status === "skipped").length;
            ctx.ui.setStatus(
              "wf",
              `${s.graph.name}: ${s.status} (${complete}/${records.length}${skipped ? `, ${skipped} skipped` : ""})`,
            );
            if (error || s.status !== "active") {
              tell(error || (ctx.mode === "tui"
                ? `${s.graph.name}: ${s.status} · /wf status to view steps and reports`
                : describe(s, dir)));
            }
          },
        });
        active = runner;
        if (c.op === "cancel") {
          if (isTerminal(runner.s.status)) {
            runner.close();
            throw Error("Run is terminal");
          }
          runner.stop("cancelled");
        } else {
          runner.start(c.node);
          tell(ctx.mode === "tui"
            ? `${runner.s.graph.name}: ${runner.s.status} · /wf status`
            : `Workflow ${id}: ${dir}`);
        }
      } catch (e) {
        ctx.ui.notify(String(e), "error");
      }
    };
  pi.registerCommand("wf", { description: usage, handler: handler(parse) });
  for (const name of discover(defs)) {
    pi.registerCommand(`wf:${name}`, {
      description: `Run the ${name} workflow (provide a task)`,
      handler: handler((task) => {
        check(task.trim(), `Usage: /wf:${name} TASK`);
        return { op: "run", name, task };
      }),
    });
  }
}
