import { createContext, useContext } from "react";

import type { ToolBlockSnapshot } from "@spiritagent/api/types";

const EMPTY_CHILD_TOOLS: readonly ToolBlockSnapshot[] = [];

const ExecuteChildToolsContext = createContext<ReadonlyMap<string, readonly ToolBlockSnapshot[]>>(
  new Map(),
);

export const ExecuteChildToolsProvider = ExecuteChildToolsContext.Provider;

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
