import {
  COMPOSER_INLINE_CHIP_CLASS,
  COMPOSER_INLINE_CHIP_ICON_CLASS,
} from "./composer-inline-chip-styles.js";
import type { TerminalSnippetAttachment } from "./terminal-snippet-attachment.js";

export const TERMINAL_CHIP_CLASS = COMPOSER_INLINE_CHIP_CLASS;

export const TERMINAL_CHIP_ICON_CLASS = COMPOSER_INLINE_CHIP_ICON_CLASS;

export function formatTerminalChipLabel(
  terminalName: string,
  lineStart: number,
  lineEnd: number,
): string {
  const name = terminalName.trim() || "Terminal";
  if (lineStart > 0 && lineEnd > 0) {
    return `${name} L${lineStart}-${lineEnd}`;
  }
  return name;
}

export function formatTerminalChipTitle(attachment: TerminalSnippetAttachment): string {
  const linePart =
    attachment.lineStart > 0 && attachment.lineEnd > 0
      ? ` — L${attachment.lineStart}-${attachment.lineEnd}`
      : "";
  return `${attachment.terminalName}${linePart}`;
}
