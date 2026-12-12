import {
  parseTodoItemsFromPayload,
  type TodoDisplayItem,
} from "@spiritagent/sessions/lib/todo-tool-display";

export {
  computeTodoWriteDelta,
  formatTodoWriteDeltaDetail,
  parseTodoItemsFromPayload,
  resolveTodoWriteBeforeSnapshot,
  todoWriteSummaryDetail,
  type TodoDisplayItem,
  type TodoWriteDelta,
} from "@spiritagent/sessions/lib/todo-tool-display";

/**
 * The todo list as of this tool call: parsed from the card's own payload (post-execution output
 * first, then the request arguments), never the live session todo store. Unparseable payloads
 * return undefined, falling back to the raw detail view.
 */
export function resolveTodoToolSnapshotTodos(tool: {
  outputExcerpt?: string;
  argsExcerpt?: string;
}): TodoDisplayItem[] | undefined {
  const payload = tool.outputExcerpt?.trim() || tool.argsExcerpt?.trim();
  return payload ? parseTodoItemsFromPayload(payload) : undefined;
}
