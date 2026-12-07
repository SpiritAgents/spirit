import { createContext, useContext } from "react";

import type { ToolBlockSnapshot } from "@/types";

const EMPTY_CHILD_TOOLS: readonly ToolBlockSnapshot[] = [];

const ExecuteChildToolsContext = createContext<ReadonlyMap<string, readonly ToolBlockSnapshot[]>>(
  new Map(),
);

export const ExecuteChildToolsProvider = ExecuteChildToolsContext.Provider;

/** Inner Code Mode tool calls of one execute call, in timeline order. */
export function useExecuteChildTools(toolCallId: string | undefined): readonly ToolBlockSnapshot[] {
  const childTools = useContext(ExecuteChildToolsContext);
  return (toolCallId ? childTools.get(toolCallId) : undefined) ?? EMPTY_CHILD_TOOLS;
}
