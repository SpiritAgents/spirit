import { isDeepStrictEqual } from "node:util";
import type {
  RequestPermissionRequest,
  RequestPermissionResponse,
  ToolCallUpdate,
} from "@agentclientprotocol/sdk";
import type { HarnessTool, HarnessTurnRequest, JsonValue } from "@spiritagent/provider";
import { cancelled, withSignal } from "./connection.js";

export type DescribeAcpTool = (
  call: ToolCallUpdate,
  cwd: string,
) => Pick<HarnessTool, "name" | "operation">;

function merge(previous: ToolCallUpdate | undefined, update: ToolCallUpdate): ToolCallUpdate {
  return {
    ...previous,
    ...Object.fromEntries(Object.entries(update).filter(([, value]) => value != null)),
    toolCallId: update.toolCallId,
  };
}

function outputOf(call: ToolCallUpdate): JsonValue | undefined {
  // Raw wire values are deserialized JSON. Some agents return {} alongside a full diff.
  if (call.content?.some((block) => block.type === "diff")) return call.content as JsonValue;
  if (call.rawOutput != null) return call.rawOutput as JsonValue;
  if (call.content?.length) return call.content as JsonValue;
  return undefined;
}

function compatible(previous: ToolCallUpdate | undefined, update: ToolCallUpdate): boolean {
  if (!previous) return true;
  for (const key of ["kind", "rawInput", "locations"] as const) {
    if (
      previous[key] != null &&
      update[key] != null &&
      !isDeepStrictEqual(previous[key], update[key])
    )
      return false;
  }
  const diffs = previous.content?.filter((c) => c.type === "diff");
  return (
    !diffs?.length ||
    update.content == null ||
    isDeepStrictEqual(
      diffs,
      update.content.filter((c) => c.type === "diff"),
    )
  );
}

export class AcpTools {
  private readonly calls = new Map<string, ToolCallUpdate>();
  private readonly pending = new Set<string>();
  private readonly changed = new Set<string>();

  constructor(
    private readonly request: HarnessTurnRequest,
    private readonly describe: DescribeAcpTool,
  ) {}

  private tool(call: ToolCallUpdate): HarnessTool {
    return {
      id: call.toolCallId,
      ...this.describe(call, this.request.cwd),
      ...(call.rawInput != null ? { input: call.rawInput as JsonValue } : {}),
    };
  }

  update(update: ToolCallUpdate): void {
    this.applyUpdate(update);
  }

  private applyUpdate(update: ToolCallUpdate): ToolCallUpdate {
    const id = update.toolCallId;
    const previous = this.calls.get(id);
    if (previous?.status === "completed" || previous?.status === "failed") return previous;
    if (!compatible(previous, update)) this.changed.add(id);
    const current = merge(previous, update);
    const { status } = current;
    const terminal = status === "completed" || status === "failed";
    // Late updates and permission requests only need the terminal status. Keep large
    // diffs and outputs local to this dispatch even on a long-running turn.
    this.calls.set(id, terminal ? { toolCallId: id, status } : current);
    if (!previous) this.request.emit({ type: "tool", tool: this.tool(current), phase: "start" });
    if (
      !terminal &&
      ((previous && !isDeepStrictEqual(this.tool(previous), this.tool(current))) ||
        (update.content != null && !isDeepStrictEqual(previous?.content, update.content)) ||
        (update.rawOutput != null && !isDeepStrictEqual(previous?.rawOutput, update.rawOutput)))
    ) {
      // ACP content is a replacement snapshot, not a delta.
      const text = current.content
        ?.flatMap((block) =>
          block.type === "content" && block.content.type === "text" ? [block.content.text] : [],
        )
        .join("\n");
      const output = text || current.rawOutput;
      this.request.emit({
        type: "tool",
        tool: this.tool(current),
        phase: "update",
        ...(output != null ? { output: output as JsonValue } : {}),
      });
    }
    if (terminal) {
      const output = outputOf(current);
      this.request.emit({
        type: "tool",
        tool: this.tool(current),
        phase: current.status === "failed" ? "error" : "done",
        ...(output !== undefined ? { output } : {}),
      });
    }
    return current;
  }

  async permission({
    options,
    toolCall,
  }: RequestPermissionRequest): Promise<RequestPermissionResponse> {
    const id = toolCall.toolCallId;
    const previous = this.calls.get(id);
    if (
      this.pending.has(id) ||
      this.request.signal.aborted ||
      previous?.status === "completed" ||
      previous?.status === "failed" ||
      !compatible(previous, toolCall)
    )
      return cancelled;
    const once = options.filter((o) => o.kind === "allow_once");
    const deny = options.filter((o) => o.kind === "reject_once");
    if (
      !once.length ||
      (once.length > 1 && !this.request.askQuestions) ||
      new Set(options.map((o) => o.optionId)).size !== options.length
    )
      return cancelled;
    const current = this.applyUpdate(toolCall);
    if (this.changed.has(id)) return cancelled;
    const requested = this.tool(current);
    this.pending.add(id);
    try {
      const result = await withSignal(
        this.request.requestPermission(requested),
        this.request.signal,
      );
      let selected = once[0];
      if (result === "allow" && once.length > 1) {
        // Multiple one-time variants require the user's exact choice after the host gate.
        const choice = await withSignal(
          this.request.askQuestions!(
            {
              questions: [
                {
                  id: "permission",
                  allowCustomText: false,
                  title: toolCall.title || requested.name,
                  options: once.map((o) => ({ id: o.optionId, label: o.name })),
                },
              ],
            },
            id,
          ),
          this.request.signal,
        );
        if (choice.status !== "answered" || choice.answers.length !== 1) return cancelled;
        const answer = choice.answers[0]!;
        if (
          answer.questionId !== "permission" ||
          answer.selectedOptionIds.length !== 1 ||
          answer.customText?.trim()
        )
          return cancelled;
        selected = once.find((o) => o.optionId === answer.selectedOptionIds[0]);
      }
      const latest = this.calls.get(id);
      if (
        this.request.signal.aborted ||
        this.changed.has(id) ||
        !latest ||
        latest.status === "completed" ||
        latest.status === "failed" ||
        !isDeepStrictEqual(requested, this.tool(latest))
      )
        return cancelled;
      // Remembering a decision is entirely up to the host. Never broaden it in the agent.
      const option =
        result === "allow"
          ? selected
          : result === "deny" && deny.length === 1
            ? deny[0]
            : undefined;
      return option ? { outcome: { outcome: "selected", optionId: option.optionId } } : cancelled;
    } catch {
      return cancelled;
    } finally {
      this.pending.delete(id);
    }
  }

  finish(): void {
    for (const [toolCallId, call] of this.calls) {
      if (call.status === "completed" || call.status === "failed") continue;
      this.update({
        toolCallId,
        status: "failed",
        rawOutput: "Tool execution ended without a result.",
      });
    }
  }
}
