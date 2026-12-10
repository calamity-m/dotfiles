import { getMarkdownTheme, type ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { Markdown } from "@earendil-works/pi-tui";
import { frame, frameInset } from "./frame.ts";

export async function previewReport(
  ctx: ExtensionCommandContext,
  title: string,
  report: string | (() => string),
  signal: AbortSignal,
) {
  if (signal.aborted) return false;
  let cleanup: (() => void) | undefined;
  try {
    return await ctx.ui.custom<boolean>((tui, theme, keys, done) => {
      let current = "";
      const markdown = new Markdown("", 1, 0, getMarkdownTheme());
      const refresh = () => {
        try {
          current = typeof report === "function" ? report() : report;
        } catch (e) {
          current = `Could not read step activity: ${e.message}`;
        }
        markdown.setText(current || "No report or failure diagnostic saved for this step yet.");
      };
      refresh();
      let offset = 0;
      let lastOffset = 0;
      const page = () => Math.max(1, Math.min(20, tui.terminal.rows - 8));
      const cancel = () => done(false);
      signal.addEventListener("abort", cancel, { once: true });
      const timer = typeof report === "function" ? setInterval(() => {
        refresh();
        tui.requestRender();
      }, 1_000) : undefined;
      timer?.unref();
      cleanup = () => {
        if (timer) clearInterval(timer);
        signal.removeEventListener("abort", cancel);
      };
      return {
        render(width) {
          const lines = markdown.render(Math.max(1, width - frameInset));
          lastOffset = Math.max(0, lines.length - page());
          offset = Math.min(offset, lastOffset);
          const end = Math.min(offset + page(), lines.length);
          const position = lastOffset ? `  ${offset + 1}–${end}/${lines.length}` : "";
          const live = typeof report === "function" ? "Live · 1s · " : "";
          const help = live + (current ? "i: insert into draft · Esc: back" : "Esc: back");
          return frame([
            theme.fg("accent", title + position),
            ...lines.slice(offset, end),
            theme.fg("dim", lastOffset ? `↑/↓ or PgUp/PgDn · ${help}` : help),
          ], width, theme);
        },
        handleInput(data) {
          if (keys.matches(data, "tui.select.cancel")) return done(false);
          if (data === "i" && current) return done(true);
          const delta = keys.matches(data, "tui.select.up") ? -1
            : keys.matches(data, "tui.select.down") ? 1
            : keys.matches(data, "tui.select.pageUp") ? -page()
            : keys.matches(data, "tui.select.pageDown") ? page()
            : 0;
          if (delta) {
            offset = Math.max(0, Math.min(lastOffset, offset + delta));
            tui.requestRender();
          }
        },
        invalidate() {
          markdown.invalidate();
        },
        dispose: () => cleanup?.(),
      };
    }, { overlay: true, overlayOptions: { width: "90%" } });
  } finally {
    cleanup?.();
  }
}
