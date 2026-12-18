import {
  getAgentDir,
  type ExtensionAPI,
  type ExtensionCommandContext,
} from "@earendil-works/pi-coding-agent";
import { basename, join } from "node:path";
import { check, discover, load, resolve } from "./definitions.ts";
import { parse, usage } from "./commands.ts";
import { create, isTerminal, loadState, runDir, runs, selectedCwd } from "./state.ts";
import { Runner } from "./runner.ts";
import { execute } from "./child.ts";
import { Dialogs } from "./dialogs.ts";
import { showApproval } from "./approval-view.ts";
import { browseRuns, runningDetail } from "./run-browser.ts";
import type { State, WorkflowCallback } from "./types.ts";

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
      const attempt = r.attempts.at(-1);
      return [
        [`${n.id}: ${r.status}${detail ? ` (${detail})` : ""}`, attempt?.error, r.output && join(dir, r.output)].filter(Boolean).join(" "),
        runningDetail(dir, s, n),
        !("callback" in n) && r.status === "running" && attempt && `Logs: ${join(dir, n.id, `attempt-${attempt.number}`)}`,
      ].filter(Boolean).join("\n  ");
    }),
  ].join("\n");
}
export default function workflow(pi: ExtensionAPI) {
  if (process.env.PI_WORKFLOW_CHILD === "1") return;
  const defs = join(getAgentDir(), "workflows"),
    root = join(getAgentDir(), "workflow-runs"),
    dialogs = new Dialogs();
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
    dialogs.cancel();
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
        const definition = async (name: string) => {
          const { definition, definitionHash } = await load(defs, name);
          return resolve(definition, name, settings, ctx.getSystemPromptOptions().skills ?? [], definitionHash);
        };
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
            check(!browser && !active?.dialog && !dialogs.busy, "A workflow dialog is already open");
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
          dialogs.cancel();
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
          callback: async (name, node, context) => {
            let run: WorkflowCallback | undefined;
            try {
              const { definitionHash } = node.callback;
              check(definitionHash, "Missing saved workflow definition hash");
              const { definition } = await load(defs, name, definitionHash);
              check(definition?.name === name && Array.isArray(definition.nodes), "Invalid workflow definition");
              const matches = definition.nodes.filter((n) => n?.id === node.id);
              run = matches[0]?.run;
              check(matches.length === 1 && typeof run === "function", `Missing or invalid run for node ${node.id}`);
            } catch (e) {
              throw Error(`Cannot load callback ${name}/${node.id}: ${e}. Restore the original definition or start a new run.`);
            }
            context.signal.throwIfAborted();
            return run(context);
          },
          execute: (job) => execute(job, {
            approve: ctx.hasUI ? (request, signal) => dialogs.run(signal, async (signal) => {
              await closeBrowser();
              if (ended || runner.closed || runner.s.status !== "active" || signal.aborted) return;
              const answer = await showApproval(ctx,
                `Workflow ${runner.s.graph.name} / ${runner.s.id} / ${job.node.id} / ${basename(job.dir)} · cwd ${job.cwd}`,
                request, signal);
              if (!ended && runner.s.status === "active" && !signal.aborted) return answer;
            }) : undefined,
          }),
          approve: ctx.hasUI
            ? (nodes, s, signal) => dialogs.run(signal, async (signal) => {
                // Never stack an approval prompt over the run browser.
                await closeBrowser();
                if (ended || signal.aborted) return;
                const answer = await ctx.ui.select(
                  "Authorize this batch?\n" +
                    nodes
                      .map(
                        (n) => {
                          const kind = "callback" in n
                            ? "local TypeScript"
                            : `${n.model}, ${n.thinking}, tools [${n.tools.join(", ")}]` +
                              (n.sessionFrom ? ` · fork session from ${n.sessionFrom}` : "");
                          const inputs = n.dependsOn.map((id) => join(dir, s.nodes[id].output!)).join(", ");
                          const cwd = selectedCwd(s, n) ?? `unavailable (from ${n.cwdFrom})`;
                          return `${n.id}: ${kind} · cwd ${cwd}\ninputs: ${inputs || "(task only)"}`;
                        },
                      )
                      .join("\n"),
                  ["approve", "remain paused", "cancel"],
                  { signal },
                );
                if (answer !== "approve") dialogs.cancel();
                return answer;
              })
            : undefined,
          notify: (s, error) => {
            if (s.status !== "active") dialogs.cancel();
            const records = Object.values(s.nodes);
            const complete = records.filter((n) => n.status === "succeeded").length;
            const skipped = records.filter((n) => n.status === "skipped").length;
            const running = s.graph.nodes.filter((n) => s.nodes[n.id].status === "running").map((n) => n.id);
            ctx.ui.setStatus(
              "wf",
              `${s.graph.name}: ${s.status} (${complete}/${records.length}${skipped ? `, ${skipped} skipped` : ""})${running.length ? ` · running: ${running.join(", ")}` : ""}`,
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
