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

export interface HarnessContext<T> {
  continuation?: boolean;
  history: readonly LlmMessage[];
  signal: AbortSignal;
  emit(
    event: Extract<
      RuntimeEvent<T>,
      {
        kind:
          | "assistant-chunk"
          | "update-pending-assistant-thinking"
          | "tool-call-started"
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
  approve(input: RuntimePendingApproval<T>, signal?: AbortSignal): Promise<RuntimeApprovalDecision>;
}

export type HarnessDriver<T> = (context: HarnessContext<T>) => Promise<{ checkpoint?: JsonObject }>;

/** Native agent work is observational. No tool in this turn is ever scheduled by the Spirit tool loop. */
export class HarnessTurn<T> {
  readonly controller = new AbortController();
  readonly executions: RuntimeToolExecution<T>[] = [];
  readonly settled = deferred<void>();
  private readonly open = new Map<
    string,
    Extract<RuntimeEvent<T>, { kind: "tool-call-started" }>
  >();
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

  private flushText(checkpoint?: JsonObject) {
    if (!this.segment && !checkpoint) return;
    this.history.push({
      role: "assistant",
      content: this.segment ? [{ type: "text", text: this.segment }] : [],
      ...(checkpoint ? { providerState: checkpoint } : {}),
    });
    this.segment = "";
  }

  private finishTool(execution: RuntimeToolExecution<T>) {
    this.open.delete(execution.toolCallId);
    this.flushText();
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
        providerState: { harnessActivity: true, failed },
      },
    );
    this.executions.push(execution);
    this.send({ kind: "tool-execution-finished", execution });
  }

  async run(driver: HarnessDriver<T>, continuation: boolean) {
    for (;;) {
      this.controller.signal.throwIfAborted();
      const result = await driver({ ...this.context(), continuation });
      if (!this.guidance.length || this.controller.signal.aborted) return result;
      // A native permission response only accepts a choice. Resume after the
      // downstream turn settles so the user's correction is delivered exactly once.
      this.finish(result.checkpoint);
      for (const message of this.guidance.splice(0)) {
        this.history.push({
          role: "user",
          content: [{ type: "text", text: formatUserMessageContentForLlm(message) }],
        });
      }
      continuation = false;
    }
  }

  private context(): HarnessContext<T> {
    const { signal } = this.controller;
    const hooks = this.hookRuntime;
    return {
      history: this.history,
      signal,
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
          case "tool-call-started":
            this.flushThought("before-next-tool");
            this.open.set(event.toolCallId, event);
            break;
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

  finish(checkpoint?: JsonObject) {
    for (const item of this.queue.splice(0)) item.resolve({ kind: "deny" });
    this.flushThought("after-stream");
    for (const { toolCallId, toolName, request } of this.open.values()) {
      this.finishTool({
        toolCallId,
        toolName,
        request,
        failed: true,
        output: "The agent stopped without reporting a result.",
      });
    }
    this.flushText(checkpoint);
  }
}
