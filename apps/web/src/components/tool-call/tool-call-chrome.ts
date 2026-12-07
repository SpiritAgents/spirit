/** Fade used by tool card expand arrows and header actions until the header row is hovered or focused. */
export const TOOL_CARD_HOVER_REVEAL_CLASS =
  "opacity-0 transition-all duration-150 group-hover:opacity-100 group-focus-visible:opacity-100 group-has-[:focus-visible]:opacity-100";

/** Muted ghost icon button used in inline tool card headers (Execute header actions, MCP App actions). */
export const TOOL_CARD_HEADER_BUTTON_CLASS =
  "text-muted-foreground hover:text-muted-foreground aria-expanded:bg-transparent aria-expanded:text-muted-foreground aria-expanded:hover:bg-canvas-hover";
