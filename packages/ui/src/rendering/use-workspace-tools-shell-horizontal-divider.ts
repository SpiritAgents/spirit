import type { RefObject } from "react";

import { useDirection } from "../direction.js";
import { useShellDivider } from "./use-shell-divider.js";
import {
  getWorkspaceToolsShellDividerInsetBounds,
  getWorkspaceToolsShellSplit,
  shellLocalLengthFromViewportDelta,
} from "./workspace-tools-panel-edge.js";

type ShellHorizontalDividerEdge = "top" | "bottom";

type UseWorkspaceToolsShellHorizontalDividerOptions = {
  enabled?: boolean;
  edge?: ShellHorizontalDividerEdge;
  dividerAttr: string;
  /** Re-sync when these elements resize (e.g. sibling pane height changes). */
  watchRefs?: RefObject<HTMLElement | null>[];
  /** Primitive invalidation key to re-sync when external layout state changes. */
  layoutKey?: string | number;
};

const WORKSPACE_TOOLS_DIVIDER_CLASS = "pointer-events-none absolute z-20 h-px bg-border/40";

function serializeLayoutDeps(deps: readonly unknown[]): string {
  return deps
    .map((dep) => {
      if (dep === null) return "null";
      if (dep === undefined) return "undefined";
      if (typeof dep === "string" || typeof dep === "number" || typeof dep === "boolean") {
        return `${typeof dep}:${String(dep)}`;
      }
      return String(dep);
    })
    .join("|");
}

function getWorkspaceToolsInsetBounds(shellSplit: HTMLElement) {
  return getWorkspaceToolsShellDividerInsetBounds(shellSplit);
}

/**
 * Draws one horizontal divider in the workspace tools shell layer, level with an edge of a
 * piece of fixed panel chrome (tab bar, toolbar, pane header), starting at the shell's
 * vertical resize line. The line is positioned from script, so the anchor must not scroll:
 * dividers that belong to scrolling content are rules of that content instead
 * (`rendering/rules.css`).
 */
export function useWorkspaceToolsShellHorizontalDivider(
  anchorRef: RefObject<HTMLElement | null>,
  {
    enabled = true,
    edge = "bottom",
    dividerAttr,
    watchRefs = [],
    layoutKey,
  }: UseWorkspaceToolsShellHorizontalDividerOptions,
  layoutDeps: readonly unknown[] = [],
) {
  const dir = useDirection();
  const baseLayoutKey =
    layoutKey !== undefined
      ? layoutKey
      : layoutDeps.length > 0
        ? serializeLayoutDeps(layoutDeps)
        : undefined;
  const resolvedLayoutKey = baseLayoutKey !== undefined ? `${dir}:${String(baseLayoutKey)}` : dir;

  useShellDivider(anchorRef, {
    getShell: getWorkspaceToolsShellSplit,
    dividerAttr,
    orientation: "horizontal",
    edge,
    enabled,
    className: WORKSPACE_TOOLS_DIVIDER_CLASS,
    watchRefs,
    getInsetBounds: getWorkspaceToolsInsetBounds,
    localLengthFromViewportDelta: shellLocalLengthFromViewportDelta,
    onUnmountBehavior: "hide",
    layoutKey: resolvedLayoutKey,
  });
}
