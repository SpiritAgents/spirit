import { randomUUID } from "node:crypto";
import { HookDeniedError } from "../hooks/errors.js";
import {
  runPreToolUseGate,
  runPostToolUseSideEffects,
  postHookToolInputFromPreGate,
  type PreToolUseGateResult,
  type ToolHookRuntime,
} from "../hooks/tool-hooks.js";
import type { JsonObject, LlmMessage, ToolCallRequest, ToolExecutionOutput } from "../ports.js";
import type {
  RuntimeApprovalDecision,
  RuntimeEvent,
  RuntimePendingApproval,
  RuntimeToolExecution,
} from "./types.js";
import { formatUserMessageContentForLlm } from "./user-turn-timestamp.js";

// A native permission response cannot substitute new arguments.
async function denyNativeRewrite(): Promise<never> {
  throw new HookDeniedError({
    hookEventName: "preToolUse",
    userMessage: "Cannot apply updated input to a native tool.",
    agentMessage: undefined,
  });
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

type ToolStart<T> = Extract<RuntimeEvent<T>, { kind: "tool-call-started" }>;

export interface HarnessContext<T> {
  continuation?: boolean;
  history: readonly LlmMessage[];
  signal: AbortSignal;
  /** Commit the complete native response before recording a resume checkpoint. */
  flushOutput(): void;
  /** Reserve a position until late metadata distinguishes a native call from a bridge echo. */
  deferToolStart(start: ToolStart<T>): (confirmed?: ToolStart<T>) => void;
  emit(
    event: Extract<
      RuntimeEvent<T>,
      {
        kind:
          | "assistant-chunk"
          | "update-pending-assistant-thinking"
          | "tool-call-started"
          | "tool-execution-ui-updated"
          | "plan-updated"
          | "tool-execution-finished"
          | "context-usage-updated";
      }
    >,
  ): void;
  preToolUse(
    call: ToolCallRequest,
    request: T,
    parseUpdatedRequest?: (input: JsonObject) => Promise<T>,
  ): Promise<PreToolUseGateResult<T>>;
  postToolUse(
    call: ToolCallRequest,
    gate: PreToolUseGateResult<T>,
    output: ToolExecutionOutput,
    durationMs: number,
    failed: boolean,
  ): Promise<void>;
  askQuestions?(
    input: import("./types.js").RuntimePendingQuestions<T>,
  ): Promise<import("../ports.js").AskQuestionsResult>;
  approve(input: RuntimePendingApproval<T>, signal?: AbortSignal): Promise<RuntimeApprovalDecision>;
}

export type HarnessDriver<T> = (context: HarnessContext<T>) => Promise<{
  checkpoint?: JsonObject;
  suggestion?: string | null;
}>;

type ToolSlot<T> = {
  start: ToolStart<T>;
  deferred?: boolean;
  execution?: RuntimeToolExecution<T>;
};

/** Native agent work is observational. No tool in this turn is ever scheduled by the Spirit tool loop. */
export class HarnessTurn<T> {
  readonly controller = new AbortController();
  readonly executions: RuntimeToolExecution<T>[] = [];
  readonly settled = deferred<void>();
  private readonly open = new Map<string, ToolSlot<T>>();
  private readonly segments: (string | ToolSlot<T>)[] = [];
  private readonly hookContexts: LlmMessage[] = [];
  private readonly queue: {
    input: RuntimePendingApproval<T>;
    resolve: (decision: RuntimeApprovalDecision) => void;
  }[] = [];
  private readonly guidance: string[] = [];
  private segment = "";
  private thought = "";
  text = "";
  constructor(
    private readonly history: LlmMessage[],
    private readonly send: (event: RuntimeEvent<T>) => void,
    private readonly hookRuntime: ToolHookRuntime<T>,
    private readonly askQuestions: NonNullable<HarnessContext<T>["askQuestions"]>,
  ) {}

  get pending() {
    return this.queue[0]?.input;
  }

  reply(decision: RuntimeApprovalDecision, requestId?: string) {
    const next = this.queue[0];
    if (!next || (requestId !== undefined && requestId !== next.input.requestId))
      throw new Error("Approval is no longer pending.");
    this.queue.shift();
    const { toolCallId, toolName, request } = next.input;
    if (toolCallId)
      this.send({
        kind: "approval-resolved",
        toolCallId,
        toolName,
        request,
        decisionKind: decision.kind,
      });
    if (decision.kind === "guidance" && decision.userMessage.trim())
      this.guidance.push(decision.userMessage.trim());
    next.resolve(decision);
    if (this.pending) this.send({ kind: "approval-requested", approval: this.pending });
  }

  private flushThought(placement: "before-next-tool" | "after-stream") {
    if (!this.thought) return;
    this.send({ kind: "assistant-thinking-segment-finalized", text: this.thought, placement });
    this.thought = "";
  }

  private flushText() {
    if (this.segment) this.segments.push(this.segment);
    this.segment = "";
  }

  private reserveTool(start: ToolStart<T>): ToolSlot<T> {
    this.flushThought("before-next-tool");
    this.flushText();
    const slot = { start };
    this.segments.push(slot);
    this.open.set(start.toolCallId, slot);
    return slot;
  }

  private finishTool(execution: RuntimeToolExecution<T>) {
    const slot = this.open.get(execution.toolCallId);
    if (slot) slot.execution = execution;
    else {
      this.flushText();
      this.segments.push({ start: { kind: "tool-call-started", ...execution }, execution });
    }
    this.open.delete(execution.toolCallId);
    if (!this.open.size) this.commitSegments();
    this.send({ kind: "tool-execution-finished", execution });
  }

  // Reserve each card's position at start, but publish its call/result together.
  // Concurrent calls can finish in reverse order with text between their starts.
  private commitSegments() {
    for (const segment of this.segments.splice(0)) {
      if (typeof segment === "string")
        this.history.push({ role: "assistant", content: [{ type: "text", text: segment }] });
      else this.commitTool(segment.execution!);
    }
  }

  private commitTool(execution: RuntimeToolExecution<T>) {
    const { toolCallId, toolName, request, output, failed } = execution;
    // Keep the archive shape used by native tool cards. Only the model projection
    // turns these pairs into inert history when another harness takes over.
    this.history.push(
      {
        role: "assistant",
        content: [],
        toolCalls: [{ id: toolCallId, name: toolName, argumentsJson: JSON.stringify(request) }],
        providerState: { harnessActivity: true },
      },
      {
        role: "tool",
        toolCallId,
        content: [{ type: "text", text: output }],
        providerState: {
          harnessActivity: true,
          failed,
          ...(execution.hostUi?.providerTool
            ? { providerTool: execution.hostUi.providerTool }
            : {}),
        },
      },
    );
    this.executions.push(execution);
  }

  async run(driver: HarnessDriver<T>, continuation: boolean) {
    for (;;) {
      this.controller.signal.throwIfAborted();
      let result: Awaited<ReturnType<HarnessDriver<T>>>;
      try {
        result = await driver({ ...this.context(), continuation });
      } catch (error) {
        // Rejecting a permission may end the provider turn with an error. Start
        // fresh from the transcript in that case, without reusing an uncertain cursor.
        if (!this.guidance.length || this.controller.signal.aborted) throw error;
        result = {};
      }
      if (!this.guidance.length || this.controller.signal.aborted) return result;
      // A native permission response only accepts a choice. Resume after the
      // downstream turn settles so the user's correction is delivered exactly once.
      this.finish(result.checkpoint);
      continuation = false;
    }
  }

  private context(): HarnessContext<T> {
    const { signal } = this.controller;
    const hooks: ToolHookRuntime<T> = {
      options: this.hookRuntime.options,
      // The provider has not seen these messages. Append them after its checkpoint.
      recordContextMessage: (role, text) => {
        if (!signal.aborted) this.hookContexts.push({ role, content: [{ type: "text", text }] });
      },
    };
    return {
      history: this.history,
      signal,
      flushOutput: () => this.flushOutput(),
      askQuestions: this.askQuestions,
      deferToolStart: (start) => {
        const slot = this.reserveTool(start);
        slot.deferred = true;
        return (confirmed) => {
          if (this.open.get(start.toolCallId) !== slot || !slot.deferred) return;
          slot.deferred = false;
          if (confirmed) {
            slot.start = confirmed;
            this.send(confirmed);
          } else {
            this.open.delete(start.toolCallId);
            this.segments.splice(this.segments.indexOf(slot), 1);
            if (!this.open.size) this.commitSegments();
          }
        };
      },
      preToolUse: (call, request, parseUpdatedRequest = denyNativeRewrite) =>
        runPreToolUseGate(hooks, call, request, parseUpdatedRequest),
      postToolUse: (call, gate, output, durationMs, failed) =>
        runPostToolUseSideEffects(
          hooks,
          call,
          postHookToolInputFromPreGate(gate, call.argumentsJson),
          output,
          durationMs,
          failed,
        ),
      approve: (input, requestSignal) => {
        if (signal.aborted || requestSignal?.aborted) return Promise.resolve({ kind: "deny" });
        const approval = { ...input, requestId: randomUUID() };
        const { promise, resolve } = deferred<RuntimeApprovalDecision>();
        const cancel = () => {
          if (signal.aborted) return; // The turn will drain all approvals in finish().
          const index = this.queue.findIndex((item) => item.input === approval);
          // Only the head has been published to the host.
          if (index === 0) this.reply({ kind: "deny" }, approval.requestId);
          else if (index > 0) this.queue.splice(index, 1)[0]!.resolve({ kind: "deny" });
        };
        requestSignal?.addEventListener("abort", cancel, { once: true });
        this.queue.push({
          input: approval,
          resolve: (decision) => {
            requestSignal?.removeEventListener("abort", cancel);
            resolve(decision);
          },
        });
        if (this.queue.length === 1) this.send({ kind: "approval-requested", approval });
        return promise;
      },
      emit: (event) => {
        if (signal.aborted) return;
        switch (event.kind) {
          case "tool-call-started": {
            if (this.open.has(event.toolCallId)) return;
            this.reserveTool(event);
            break;
          }
          case "tool-execution-finished":
            this.finishTool(event.execution);
            return;
          case "assistant-chunk":
            this.flushThought("after-stream");
            this.text += event.text;
            this.segment += event.text;
            break;
          case "update-pending-assistant-thinking":
            this.thought = event.text;
            break;
        }
        this.send(event);
      },
    };
  }

  private flushOutput() {
    for (const item of this.queue.splice(0)) item.resolve({ kind: "deny" });
    this.flushThought("after-stream");
    for (const { start, deferred } of this.open.values()) {
      if (deferred) this.send(start);
      const { toolCallId, toolName, request, hostUi } = start;
      this.finishTool({
        toolCallId,
        toolName,
        request,
        ...(hostUi ? { hostUi } : {}),
        failed: true,
        output: "The agent stopped without reporting a result.",
      });
    }
    this.flushText();
    this.commitSegments();
  }

  finish(checkpoint?: JsonObject) {
    this.flushOutput();
    if (checkpoint)
      this.history.push({ role: "assistant", content: [], providerState: checkpoint });
    this.history.push(...this.hookContexts.splice(0));
    for (const message of this.guidance.splice(0)) {
      this.history.push({
        role: "user",
        content: [{ type: "text", text: formatUserMessageContentForLlm(message) }],
      });
    }
  }
}
