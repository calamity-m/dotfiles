import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { Text, matchesKey, truncateToWidth } from "@earendil-works/pi-tui";
import type { ApprovalRequest } from "./child-rpc.ts";

// Commands and extension-provided text must not inject terminal controls.
const literal = (text: string) => text.replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f]/g,
  (char) => char === "\t" ? "    " : `\\x${char.charCodeAt(0).toString(16).padStart(2, "0")}`);
const singleLine = (text: string) => literal(text).replaceAll("\n", "\\n");

export async function showApproval(
  ctx: ExtensionCommandContext,
  source: string,
  request: ApprovalRequest,
  signal: AbortSignal,
): Promise<string | boolean | undefined> {
  if (!ctx.hasUI || signal.aborted) return;
  const options = request.method === "select" ? request.options : ["Deny", "Allow once"];
  const title = literal(request.title + (request.method === "confirm" ? `\n${request.message}` : ""));
  if (ctx.mode !== "tui") {
    const dismiss = "Dismiss workflow request";
    const choices = options.map((option, i) => `${i + 1}. ${singleLine(option)}`);
    const answer = await ctx.ui.select(`${literal(source)}\n${title}`, [dismiss, ...choices], { signal });
    if (signal.aborted) return;
    const index = choices.indexOf(answer!);
    if (index < 0) return;
    return request.method === "select" ? options[index] : index === 1;
  }
  let cancel: (() => void) | undefined;
  try {
    const index = await ctx.ui.custom<number | undefined>((tui, theme, keys, done) => {
      // Include the full options in the scrollable body as well as the picker;
      // neither a long command nor a long option may be silently truncated.
      const text = new Text(`${literal(source)}\n\n${title}\n\nOptions:\n${options.map((s, i) => `${i + 1}. ${literal(s)}`).join("\n")}`, 0, 0);
      let selected = -1, offset = 0, lastOffset = 0, page = 1;
      cancel = () => done(undefined);
      signal.addEventListener("abort", cancel, { once: true });
      if (signal.aborted) cancel();
      return {
        capturesViewportInput: true,
        render(width) {
          const lines = text.render(width);
          page = Math.max(1, Math.min(12, tui.terminal.rows - options.length - 7));
          lastOffset = Math.max(0, lines.length - page);
          offset = Math.min(offset, lastOffset);
          return [
            theme.fg("accent", singleLine(source)),
            ...lines.slice(offset, offset + page),
            theme.fg("dim", `Request lines ${offset + 1}–${Math.min(offset + page, lines.length)}/${lines.length} · PgUp/PgDn, Home/End`),
            ...["Dismiss / deny request", ...options.map(singleLine)].map((label, i) =>
              i - 1 === selected ? theme.fg("accent", `› ${label}`) : `  ${label}`),
            theme.fg("dim", "↑/↓ choose · Enter confirm · Esc deny · This request only"),
          ].map((line) => truncateToWidth(line, width));
        },
        handleInput(data) {
          if (keys.matches(data, "tui.select.cancel")) return done(undefined);
          if (keys.matches(data, "tui.select.confirm")) return done(selected < 0 ? undefined : selected);
          if (keys.matches(data, "tui.select.up")) selected = Math.max(-1, selected - 1);
          else if (keys.matches(data, "tui.select.down")) selected = Math.min(options.length - 1, selected + 1);
          else if (keys.matches(data, "tui.select.pageUp")) offset = Math.max(0, offset - page);
          else if (keys.matches(data, "tui.select.pageDown")) offset = Math.min(lastOffset, offset + page);
          else if (matchesKey(data, "home")) offset = 0;
          else if (matchesKey(data, "end")) offset = lastOffset;
          tui.requestRender();
        },
        invalidate() { text.invalidate(); },
      };
    }, { blocked: { kind: "permission", message: literal(source) } });
    if (signal.aborted || index === undefined) return;
    return request.method === "select" ? options[index] : index === 1;
  } finally {
    if (cancel) signal.removeEventListener("abort", cancel);
  }
}
