export const WORKSPACE_TOOLS_SPLIT_SELECTOR = "[data-workspace-tools-split]";
export const WORKSPACE_TOOLS_RESIZE_LINE_SELECTOR =
  "#workspace-tools-panel-shell [role='separator'][aria-orientation='vertical'] div[aria-hidden='true']";
export const PR_SUBTAB_SHELL_DIVIDER_ATTR = "data-spirit-pr-subtab-shell-divider";
export const PR_LIST_SEARCH_SHELL_DIVIDER_ATTR = "data-spirit-pr-list-search-shell-divider";
export const PR_OVERVIEW_SHELL_DIVIDER_ATTR = "data-spirit-pr-overview-shell-divider";
export const FILES_EXPLORER_TOOLBAR_SHELL_DIVIDER_ATTR =
  "data-spirit-files-explorer-toolbar-shell-divider";
export const WORKSPACE_TOOL_TABS_SHELL_DIVIDER_ATTR =
  "data-spirit-workspace-tool-tabs-shell-divider";
export const GIT_CHANGES_HEADER_SHELL_DIVIDER_ATTR = "data-spirit-git-changes-header-shell-divider";
export const GIT_CHANGES_HISTORY_SPLIT_SHELL_DIVIDER_ATTR =
  "data-spirit-git-changes-history-split-shell-divider";
export const GIT_HISTORY_HEADER_SHELL_DIVIDER_ATTR = "data-spirit-git-history-header-shell-divider";

export function getWorkspaceToolsShellSplit(): HTMLElement | null {
  return document.querySelector<HTMLElement>(WORKSPACE_TOOLS_SPLIT_SELECTOR);
}

/** getBoundingClientRect deltas are already local CSS px under native Chromium page zoom. */
export function shellLocalLengthFromViewportDelta(delta: number): number {
  return delta;
}

/** Left offset for shell dividers: start at the workspace tools resize line right edge. */
export function getWorkspaceToolsShellDividerLeftPx(shellSplit: HTMLElement): number {
  const shellRect = shellSplit.getBoundingClientRect();
  const resizeLine = shellSplit.ownerDocument.querySelector<HTMLElement>(
    WORKSPACE_TOOLS_RESIZE_LINE_SELECTOR,
  );
  const resizeLineRect = resizeLine?.getBoundingClientRect();
  const viewportDelta = resizeLineRect ? Math.max(0, resizeLineRect.right - shellRect.left) : 1;
  return shellLocalLengthFromViewportDelta(viewportDelta);
}

/**
 * Horizontal inset bounds for workspace-tools shell dividers.
 * In LTR the tools panel sits on the right (resize line on its left edge);
 * in RTL the tools panel sits on the left (resize line on its right edge).
 */
export function getWorkspaceToolsShellDividerInsetBounds(shellSplit: HTMLElement): {
  leftPx: number;
  rightPx: number;
} {
  const doc = shellSplit.ownerDocument;
  const view = doc.defaultView ?? (typeof window !== "undefined" ? window : null);
  const computedDir = view ? view.getComputedStyle(shellSplit).direction : "";
  const isRtl =
    computedDir === "rtl" || computedDir === "ltr"
      ? computedDir === "rtl"
      : doc.documentElement.dir === "rtl";
  const shellRect = shellSplit.getBoundingClientRect();
  const resizeLine = doc.querySelector<HTMLElement>(WORKSPACE_TOOLS_RESIZE_LINE_SELECTOR);
  const resizeLineRect = resizeLine?.getBoundingClientRect();
  if (!isRtl) {
    const viewportDelta = resizeLineRect ? Math.max(0, resizeLineRect.right - shellRect.left) : 1;
    return {
      leftPx: shellLocalLengthFromViewportDelta(viewportDelta),
      rightPx: 0,
    };
  }
  const viewportDelta = resizeLineRect ? Math.max(0, shellRect.right - resizeLineRect.left) : 1;
  return {
    leftPx: 0,
    rightPx: shellLocalLengthFromViewportDelta(viewportDelta),
  };
}
