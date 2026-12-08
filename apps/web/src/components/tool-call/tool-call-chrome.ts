/** Instant hover/focus reveal used by minimal card expand arrows and header actions. */
export const TOOL_CARD_HOVER_REVEAL_CLASS =
  "opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100 group-has-[:focus-visible]:opacity-100";

/** Hover-revealed expand chevron on minimal thinking/process/tool cards; animates only rotation on click. */
export const TOOL_CARD_EXPAND_CHEVRON_CLASS = `size-3 shrink-0 text-muted-foreground/55 transition-transform duration-150 ${TOOL_CARD_HOVER_REVEAL_CLASS}`;

/** Muted ghost icon button used in inline tool card headers (Execute header actions, MCP App actions). */
export const TOOL_CARD_HEADER_BUTTON_CLASS =
  "text-muted-foreground hover:text-muted-foreground aria-expanded:bg-transparent aria-expanded:text-muted-foreground aria-expanded:hover:bg-canvas-hover !transition-none";
