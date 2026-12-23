import { appendFileSync, existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { getAgentDir, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import {
  compositeTuiLine, HStack, isViewportTUI, replaceControlCharacters, truncateToWidth, visibleWidth,
  type Component, type TUI,
} from "@earendil-works/pi-tui";
import { contextParts } from "./context.ts";
import { activeProfile, cacheUsage, contextUsage, fits, gitStatus, parentLabel, sidebarWidth, tokens } from "./stats.ts";

const widget = "session-sidebar";
const enabledFile = () => join(getAgentDir(), "session-sidebar.enabled");

function mount(tui: TUI, sidebar: Component) {
  if (isViewportTUI(tui)) {
    // Pi 1.10 exposes setLayoutRoot but no public getter for the existing chat layout.
    const viewport = tui as TUI & { layoutRoot?: Component };
    const chat = viewport.layoutRoot;
    if (!chat) return undefined;
    const layout = new HStack([
      { component: chat, basis: 0, grow: 1 },
      { component: sidebar, basis: sidebarWidth, shrink: 0, visible: ({ width }) => fits(width) },
    ]);
    tui.setLayoutRoot(layout);
    return () => {
      if (viewport.layoutRoot === layout) tui.setLayoutRoot(chat);
    };
  }

  // Regular mode has no layout root. Reflow the whole chat before joining
  // the visible rows, leaving Pi in charge of focus, overlays and the cursor.
  // Pi's stable TUI proxy returns a fresh method wrapper on each read. Get
  // the renderer as the method receiver so we can restore exactly what we wrap.
  const receiver = Symbol();
  const proxy = tui as TUI & { [receiver]?: () => TUI };
  proxy[receiver] = function () { return this; };
  const renderer = proxy[receiver]();
  Reflect.deleteProperty(renderer, receiver);
  const ownRender = Object.hasOwn(renderer, "render");
  const original = renderer.render;
  const render = (width: number) => {
    if (!fits(width)) return original.call(renderer, width);
    const left = width - sidebarWidth;
    const lines = original.call(renderer, left).slice();
    const start = Math.max(0, lines.length - tui.terminal.rows);
    const rows = sidebar.render(sidebarWidth);
    for (let i = 0; i < rows.length && i < tui.terminal.rows; i++) {
      const line = lines[start + i] ?? "";
      if (visibleWidth(line) <= left) {
        lines[start + i] = compositeTuiLine(line, rows[i], left, sidebarWidth, width);
      }
    }
    return lines;
  };
  renderer.render = render;
  return () => {
    if (renderer.render !== render) return;
    if (ownRender) renderer.render = original;
    else Reflect.deleteProperty(renderer, "render");
  };
}

export default function sessionSidebar(pi: ExtensionAPI) {
  let refresh: ((ctx: ExtensionContext, startingTurn?: boolean) => void) | undefined;

  function show(ctx: ExtensionContext) {
    ctx.ui.setWidget(widget, (tui, theme) => {
      let context: ReturnType<typeof contextUsage>;
      let parts: ReturnType<typeof contextParts> = [];
      let cache: ReturnType<typeof cacheUsage>;
      let model: string | undefined, thinking: string | undefined;
      let profile: string | undefined;
      let git = "—";
      const sessionId = ctx.sessionManager.getSessionId().slice(0, 8);
      const parent = ctx.sessionManager.getHeader()?.parentSession;
      let name: string | undefined;
      let turn = 0;
      const row = (label: string, value?: string) =>
        theme.fg("dim", `│ ${label.padEnd(9)}`) +
        truncateToWidth(replaceControlCharacters(value ?? "").trim() || "—", sidebarWidth - 11);
      const percent = (rate: number) => `${Math.round(rate * 100)}%`;
      const filled = (rate: number) => Math.round(Math.min(1, rate) * 20);
      const meter = (rate: number, segments: string) =>
        theme.fg("dim", "│ ") + segments + theme.fg("dim", "░".repeat(20 - filled(rate)));
      const separator = theme.fg("dim", "│");
      const rows = () => [
        theme.fg("dim", "│ Context  ") + (context ? theme.fg(
          context.rate >= 0.9 ? "error" : context.rate >= 0.75 ? "warning" : "accent",
          `${percent(context.rate)} used`,
        ) : "—"),
        ...(context ? [
          meter(context.rate, parts.map(p => theme.fg(p.color, "█".repeat(p.cells))).join("")),
          row("Tokens", `${tokens(context.used)} / ${tokens(context.limit)}`),
          row("Free", tokens(context.remaining)),
          ...parts.map(p => theme.fg("dim", "│ ") + theme.fg(p.color, `■ ${p.label.padEnd(9)}`) + `~${tokens(p.tokens)}`),
        ] : []),
        separator,
        row("Cache", cache && `${percent(cache.rate)} branch hits`),
        ...(cache ? [
          meter(cache.rate, theme.fg("success", "█".repeat(filled(cache.rate)))),
          row("Reused", `${tokens(cache.reads)} / ${tokens(cache.total)}`),
          row("Last", `${percent(cache.recent.at(-1)!)} hits`),
          row("Recent →", cache.recent.map(rate => "·▁▂▃▄▅▆▇█"[Math.ceil(rate * 8)]).join("")),
        ] : []),
        separator,
        row("Model", model),
        row("Profile", profile),
        row("Thinking", thinking),
        row("Git", git),
        separator,
        row("Session", sessionId),
        row("Turn", `#${turn}`),
        ...(name ? [row("Name", name)] : []),
        ...(parent ? [row("Parent", parentLabel(parent))] : []),
      ];
      const unmount = mount(tui, {
        render() {
          const panel = rows();
          return panel.length > tui.terminal.rows ? panel.filter(line => line !== separator) : panel;
        },
        invalidate() {},
      });
      if (!unmount) {
        ctx.ui.notify("Sidebar unavailable: Pi chat layout not found", "warning");
        return { render: () => [], invalidate() {} };
      }

      let pending: AbortController | undefined;
      refresh = (current, startingTurn) => {
        const branch = current.sessionManager.getBranch();
        name = current.sessionManager.getSessionName();
        turn = startingTurn ? 1 : 0;
        for (const entry of branch) {
          if (entry.type === "message" && entry.message.role === "assistant") turn++;
        }
        context = contextUsage(current.getContextUsage());
        parts = context ? contextParts(current.sessionManager.buildSessionProjection().messages, context.used, filled(context.rate)) : [];
        if (startingTurn) {
          tui.requestRender();
          return;
        }
        pending?.abort();
        const controller = new AbortController();
        pending = controller;
        cache = cacheUsage(branch);
        model = current.model?.id === "unknown" ? undefined : current.model?.id;
        thinking = current.thinkingLevel;
        tui.requestRender();
        void activeProfile(getAgentDir(), controller.signal).then(active => {
          if (controller.signal.aborted) return;
          profile = active;
          tui.requestRender();
        });
        void gitStatus(current.cwd, controller.signal).then(status => {
          if (controller.signal.aborted) return;
          git = status ? `${truncateToWidth(status.branch, 9)} · ${status.state}` : "—";
          tui.requestRender();
        });
      };
      refresh(ctx);
      return {
        render: () => [],
        invalidate() {},
        dispose() {
          pending?.abort();
          refresh = undefined;
          unmount();
          tui.requestRender();
        },
      };
    });
  }

  pi.registerCommand("sidebar", {
    description: "Toggle the session sidebar",
    handler: async (_args, ctx) => {
      if (ctx.mode !== "tui") return;
      const enable = !refresh;
      if (enable) show(ctx);
      else ctx.ui.setWidget(widget, undefined);
      try {
        if (enable) appendFileSync(enabledFile(), "");
        else rmSync(enabledFile(), { force: true });
      } catch {
        ctx.ui.notify("Could not save sidebar visibility for future sessions", "warning");
      }
    },
  });

  pi.on("session_start", (_event, ctx) => {
    if (ctx.mode === "tui" && existsSync(enabledFile())) show(ctx);
  });
  pi.on("session_shutdown", (_event, ctx) => {
    if (refresh) ctx.ui.setWidget(widget, undefined);
  });
  pi.on("turn_start", (_event, ctx) => refresh?.(ctx, true));
  pi.on("turn_end", (_event, ctx) => refresh?.(ctx));
  pi.on("session_info_changed", (_event, ctx) => refresh?.(ctx));
  pi.on("session_tree", (_event, ctx) => refresh?.(ctx));
  pi.on("session_compact", (_event, ctx) => refresh?.(ctx));
  pi.on("model_select", (_event, ctx) => refresh?.(ctx));
  pi.on("thinking_level_select", (_event, ctx) => refresh?.(ctx));
}
