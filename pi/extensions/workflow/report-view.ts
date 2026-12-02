import { getMarkdownTheme, type ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { Markdown, truncateToWidth } from "@earendil-works/pi-tui";

export async function previewReport(
  ctx: ExtensionCommandContext,
  title: string,
  report: string,
  signal: AbortSignal,
) {
  let cancel: (() => void) | undefined;
  try {
    return await ctx.ui.custom<boolean>((tui, theme, keys, done) => {
      const markdown = new Markdown(report || "No report or failure diagnostic saved for this step yet.", 1, 0, getMarkdownTheme());
      let offset = 0;
      let lastOffset = 0;
      const page = () => Math.max(1, Math.min(20, tui.terminal.rows - 6));
      cancel = () => done(false);
      signal.addEventListener("abort", cancel, { once: true });
      return {
        render(width) {
          const lines = markdown.render(width);
          lastOffset = Math.max(0, lines.length - page());
          offset = Math.min(offset, lastOffset);
          const end = Math.min(offset + page(), lines.length);
          const position = lastOffset ? `  ${offset + 1}–${end}/${lines.length}` : "";
          const help = report ? "i: insert into draft · Esc: back" : "Esc: back";
          return [
            truncateToWidth(theme.fg("accent", title + position), width),
            ...lines.slice(offset, end),
            truncateToWidth(theme.fg("dim", lastOffset ? `↑/↓ or PgUp/PgDn · ${help}` : help), width),
          ];
        },
        handleInput(data) {
          if (keys.matches(data, "tui.select.cancel")) return done(false);
          if (data === "i" && report) return done(true);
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
      };
    }, { overlay: true, overlayOptions: { width: "90%" } });
  } finally {
    if (cancel) signal.removeEventListener("abort", cancel);
  }
}
