import { createContext, useContext } from "react";

import type { ToolBlockSnapshot } from "@spiritagent/api/types";

const EMPTY_CHILD_TOOLS: readonly ToolBlockSnapshot[] = [];

export const EMPTY_EXECUTE_CHILD_TOOLS: ReadonlyMap<string, readonly ToolBlockSnapshot[]> =
  new Map();

const ExecuteChildToolsContext =
  createContext<ReadonlyMap<string, readonly ToolBlockSnapshot[]>>(EMPTY_EXECUTE_CHILD_TOOLS);

export const ExecuteChildToolsProvider = ExecuteChildToolsContext.Provider;

function areToolListsShallowEqual(
  prev: readonly ToolBlockSnapshot[],
  next: readonly ToolBlockSnapshot[],
): boolean {
  if (prev === next) {
    return true;
  }
  if (prev.length !== next.length) {
    return false;
  }
  for (let i = 0; i < prev.length; i += 1) {
    if (prev[i] !== next[i]) {
      return false;
    }
  }
  return true;
}

/**
 * Structurally shares the execute-child-tools map across streaming deltas so unchanged standalone
 * execute groups (including the common empty case) keep a stable context reference and avoid
 * waking every ToolCallCollapsible subscriber on unrelated text deltas.
 */
export function stabilizeExecuteChildTools(
  previous: ReadonlyMap<string, readonly ToolBlockSnapshot[]>,
  next: ReadonlyMap<string, readonly ToolBlockSnapshot[]>,
): ReadonlyMap<string, readonly ToolBlockSnapshot[]> {
  if (next.size === 0) {
    return EMPTY_EXECUTE_CHILD_TOOLS;
  }
  if (previous === next) {
    return previous;
  }
  let allReused = previous.size === next.size;
  let merged: Map<string, readonly ToolBlockSnapshot[]> | null = null;
  for (const [key, nextList] of next) {
    const prevList = previous.get(key);
    if (prevList && areToolListsShallowEqual(prevList, nextList)) {
      if (merged) {
        merged.set(key, prevList);
      }
      continue;
    }
    if (!merged) {
      merged = new Map();
      for (const [prevKey, candidateList] of next) {
        if (prevKey === key) {
          break;
        }
        merged.set(prevKey, previous.get(prevKey) ?? candidateList);
      }
    }
    merged.set(key, nextList);
    allReused = false;
  }
  return allReused ? previous : (merged ?? next);
}

/** Inner Code Mode tool calls of one standalone execute card, in timeline order. */
export function useExecuteChildTools(toolCallId: string | undefined): readonly ToolBlockSnapshot[] {
  const childTools = useContext(ExecuteChildToolsContext);
  return (toolCallId ? childTools.get(toolCallId) : undefined) ?? EMPTY_CHILD_TOOLS;
}

/** True when this execute call is registered as a standalone group (backgrounded or concurrent). */
export function useIsStandaloneExecuteGroup(toolCallId: string | undefined): boolean {
  const childTools = useContext(ExecuteChildToolsContext);
  return Boolean(toolCallId && childTools.has(toolCallId));
}
