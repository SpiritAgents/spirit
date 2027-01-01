import type {
  ConversationMessageSnapshot as Message,
  ToolBlockSnapshot as Tool,
} from "@spiritagent/api/types";
import {
  EXECUTE_TOOL_NAME,
  executeGroupIsRunning,
} from "@spiritagent/sessions/lib/execute-tool-group";

/** Repair presentation of old snapshots without rewriting stored rows or renumbering messages. */
export function reconcileConversationHistory(messages: readonly Message[]): readonly Message[] {
  const executions = new Map<string, Tool>();
  const finished = new Map<string, Tool>();
  const repeated = new Set<number>();
  let hasRunningTask = false;
  for (const [index, message] of messages.entries()) {
    if (message.role === "user" && message.sender?.kind !== "internal") executions.clear();
    const tool = message.tool;
    if (!tool) continue;
    const task = tool.backgroundTask;
    if (task) {
      if (executeGroupIsRunning(tool)) hasRunningTask = true;
      else if (tool.taskNotification || !finished.has(task.id)) finished.set(task.id, tool);
    }
    const id = tool.toolCallId;
    if (
      tool.toolName !== EXECUTE_TOOL_NAME ||
      tool.taskNotification ||
      !id ||
      id.startsWith("tool:") ||
      id.startsWith("pending:") ||
      (tool.phase !== "succeeded" && tool.phase !== "failed")
    )
      continue;
    const first = executions.get(id);
    if (
      first &&
      first.phase === tool.phase &&
      first.argsExcerpt === tool.argsExcerpt &&
      first.outputExcerpt === tool.outputExcerpt &&
      first.backgroundTask?.id === tool.backgroundTask?.id
    )
      repeated.add(index);
    else executions.set(id, tool);
  }
  if (!repeated.size && !(hasRunningTask && finished.size)) return messages;

  const result: Message[] = [];
  for (const [index, message] of messages.entries()) {
    if (repeated.has(index)) continue;
    const tool = message.tool;
    const task = tool?.backgroundTask;
    const terminal = task && finished.get(task.id);
    if (
      tool &&
      task &&
      terminal?.backgroundTask &&
      task.toolCallId === terminal.backgroundTask.toolCallId &&
      executeGroupIsRunning(tool)
    ) {
      result.push({
        ...message,
        tool: {
          ...tool,
          backgroundTask: terminal.backgroundTask,
          ...(terminal.backgroundTaskOutput
            ? { backgroundTaskOutput: terminal.backgroundTaskOutput }
            : {}),
        },
      });
    } else result.push(message);
  }
  return result;
}
