import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test, { after } from "node:test";
import { stripVTControlCharacters } from "node:util";

// The UI dependency is supplied by Pi; model display columns rather than JS length.
const mock = `
  import { stripVTControlCharacters } from "node:util";
  export function visibleWidth(text) {
    return [...stripVTControlCharacters(text)].reduce((width, char) =>
      width + (char === "界" || char === "🙂" ? 2 : char === "\u0301" ? 0 : 1), 0);
  }
  export function truncateToWidth(text, width) {
    if (visibleWidth(text) <= width) return text;
    let out = "";
    for (const char of stripVTControlCharacters(text)) {
      if (visibleWidth(out + char) > width) break;
      out += char;
    }
    return out;
  }
`;
const hook = registerHooks({ resolve(id, ctx, next) {
  return id === "@earendil-works/pi-tui"
    ? { url: `data:text/javascript,${encodeURIComponent(mock)}`, shortCircuit: true }
    : next(id, ctx);
} });
after(() => hook.deregister());
const { frame, frameInset } = await import("../extensions/workflow/frame.ts");
const { visibleWidth } = await import("@earendil-works/pi-tui");
const theme = { fg: (_, text) => `\x1b[35m${text}\x1b[0m` };

test("rounded accent frames align their edges around styled and wide Unicode text", () => {
  const lines = frame(["plain", "界🙂", "\x1b[31mstyled\x1b[0m", "e\u0301"], 12, theme);
  assert.equal(stripVTControlCharacters(lines[0]), "╭──────────╮");
  assert.equal(stripVTControlCharacters(lines.at(-1)), "╰──────────╯");
  assert.equal(lines.length, 6);
  assert(lines[0].includes("\x1b[35m"));
  assert.equal(stripVTControlCharacters(lines[2]), "│ 界🙂     │");
  assert(lines[3].includes("\x1b[31mstyled\x1b[0m"));
  for (const line of lines) assert.equal(visibleWidth(line), 12);
});

test("long content is clipped inside the border and tiny widths remain safe", () => {
  const lines = frame(["x".repeat(100)], 12, theme);
  assert.equal(stripVTControlCharacters(lines[1]), `│ ${"x".repeat(12 - frameInset)} │`);
  for (const width of [0, 1, 2, 3, 4, 5]) {
    const narrow = frame(["界🙂abcd"], width, theme);
    assert(narrow.every((line) => visibleWidth(line) <= width));
  }
});
