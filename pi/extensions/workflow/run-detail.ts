import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { truncateToWidth } from "@earendil-works/pi-tui";

export type DetailRow<T> = { id: string; label: string; value: T };
type Detail<T> = { title: string; context: string[]; rows: DetailRow<T>[] };

export async function showRunDetail<T>(
  ctx: ExtensionCommandContext,
  read: () => Detail<T>,
  lastSelected: string | undefined,
  signal: AbortSignal,
) {
  let cleanup: (() => void) | undefined;
  try {
    return await ctx.ui.custom<DetailRow<T> | undefined>((tui, theme, keys, done) => {
      let detail: Detail<T> | undefined;
      let selected = lastSelected;
      let start = 0;
      const page = () => Math.max(1, Math.min(16, tui.terminal.rows - 8));
      function refresh() {
        try {
          detail = read();
          if (!detail.rows.some((row) => row.id === selected)) selected = undefined;
        } catch {
          detail = undefined;
        }
      }
      refresh();
      selected ??= detail?.rows[0]?.id;
      const cancel = () => done(undefined);
      const timer = setInterval(() => {
        refresh();
        tui.requestRender();
      }, 1_000);
      timer.unref();
      signal.addEventListener("abort", cancel, { once: true });
      cleanup = () => {
        clearInterval(timer);
        signal.removeEventListener("abort", cancel);
      };
      return {
        render(width) {
          const rows = detail?.rows ?? [];
          const index = rows.findIndex((row) => row.id === selected);
          const size = page();
          if (index >= 0) start = Math.min(start, index);
          if (index >= start + size) start = index - size + 1;
          start = Math.min(start, Math.max(0, rows.length - size));
          const window = rows.slice(start, start + size);
          const position = rows.length > size ? ` · ${start + 1}–${start + window.length}/${rows.length}` : "";
          return [
            theme.fg("accent", detail?.title ?? "Workflow status unavailable"),
            ...(detail?.context ?? ["Could not read this run. Retrying…"]).map((line) => theme.fg("dim", line)),
            "",
            ...window.map((row) => row.id === selected ? theme.fg("accent", `› ${row.label}`) : `  ${row.label}`),
            theme.fg("dim", `Live · 1s${position} · ↑/↓ move · Enter select · Esc back`),
          ].map((line) => truncateToWidth(line, width));
        },
        handleInput(data) {
          if (keys.matches(data, "tui.select.cancel")) return done(undefined);
          if (keys.matches(data, "tui.select.confirm")) {
            // Recheck an action even if it was selected just before the next tick.
            refresh();
            const row = detail?.rows.find((entry) => entry.id === selected);
            if (row) return done(row);
            tui.requestRender();
            return;
          }
          const delta = keys.matches(data, "tui.select.up") ? -1
            : keys.matches(data, "tui.select.down") ? 1
            : keys.matches(data, "tui.select.pageUp") ? -page()
            : keys.matches(data, "tui.select.pageDown") ? page()
            : 0;
          const rows = detail?.rows ?? [];
          if (!delta || !rows.length) return;
          const index = rows.findIndex((row) => row.id === selected);
          const next = index < 0 ? (delta > 0 ? 0 : rows.length - 1) : index + delta;
          selected = rows[Math.max(0, Math.min(next, rows.length - 1))].id;
          tui.requestRender();
        },
        invalidate() {},
        dispose: cleanup,
      };
    }, { overlay: true, overlayOptions: { width: "90%" } });
  } finally {
    cleanup?.();
  }
}
