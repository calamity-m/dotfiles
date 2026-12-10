import type { Theme } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";

export const frameInset = 4; // Two border columns and one space of padding on each side.

export function frame(lines: string[], width: number, theme: Pick<Theme, "fg">) {
  if (width < frameInset) return lines.map((line) => truncateToWidth(line, width));
  const inner = width - frameInset;
  const edge = theme.fg("accent", "│");
  return [
    theme.fg("accent", `╭${"─".repeat(width - 2)}╮`),
    ...lines.map((line) => {
      const content = truncateToWidth(line, inner);
      return `${edge} ${content}${" ".repeat(Math.max(0, inner - visibleWidth(content)))} ${edge}`;
    }),
    theme.fg("accent", `╰${"─".repeat(width - 2)}╯`),
  ];
}
