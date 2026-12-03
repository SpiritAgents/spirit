import { formatChipWireBlock, scanChipWireBlocks } from "./chip-wire-block.js";

const TAB_ID_LINE_PREFIX = "Tab ID: ";

/**
 * Wire-format element block (shared by attachment + composer segment model). A leading
 * `Tab ID:` line names the tab the element was picked in, so the agent can drive it with the
 * browser tools.
 */
export function browserElementContextText(attachment: {
  pageUrl: string;
  outerHtml: string;
  sourceTabId?: string;
}): string {
  const tabId = attachment.sourceTabId?.trim();
  const body = tabId
    ? `${TAB_ID_LINE_PREFIX}${tabId}\n${attachment.outerHtml}`
    : attachment.outerHtml;
  return formatChipWireBlock(`element:${attachment.pageUrl}`, body);
}

export type ParsedBrowserElementWireBlock = {
  index: number;
  length: number;
  pageUrl: string;
  tabId?: string;
  outerHtml: string;
};

/** Scan wire text for browser element blocks. */
export function scanBrowserElementWireBlocks(content: string): ParsedBrowserElementWireBlock[] {
  return scanChipWireBlocks(content)
    .filter((block) => block.infoLine.startsWith("element:"))
    .map((block) => {
      const lineEnd = block.body.indexOf("\n");
      const tabId =
        block.body.startsWith(TAB_ID_LINE_PREFIX) && lineEnd !== -1
          ? block.body.slice(TAB_ID_LINE_PREFIX.length, lineEnd).trim()
          : "";
      return {
        index: block.index,
        length: block.length,
        pageUrl: block.infoLine.slice("element:".length),
        ...(tabId ? { tabId } : {}),
        outerHtml: tabId ? block.body.slice(lineEnd + 1) : block.body,
      };
    })
    .filter((block) => block.pageUrl.length > 0);
}
