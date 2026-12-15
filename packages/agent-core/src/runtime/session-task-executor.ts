import { parseDelayRequest } from "../background-tasks.js";
import { EXECUTE_TOOL_NAME } from "../code-mode-config.js";
import { parseExecuteToolRequest, type ExecuteToolRequest } from "../code-mode.js";
import {
  createToolExecutionTextOutput,
  type JsonObject,
  type ToolExecutionOutput,
  type ToolExecutor,
  type ToolExecutionHostUi,
  type ToolRequestExecutionMetadata,
} from "../ports.js";
import {
  formatTaskInitialResult,
  type SessionTaskContext,
  type SessionTaskManager,
  type SessionTaskResult,
  type TaskScope,
} from "./session-tasks.js";

export interface ManagedCall {
  name: string;
  argumentsJson: string;
  metadata: ToolRequestExecutionMetadata;
}

export interface SessionTaskExecutorOptions {
  manager: SessionTaskManager;
  scope: TaskScope;
  /** Shared managed-call map lifted to AgentRuntime so mid-turn host swaps preserve parsed requests. */
  calls?: WeakMap<object, ManagedCall>;
  /** Shared foreground abort handle lifted to AgentRuntime so mid-turn host swaps keep abort working. */
  foregroundAbort?: {
    signal(): AbortSignal;
    abort(reason: unknown): void;
  };
  executeCodeMode(
    request: ExecuteToolRequest,
    toolCallId: string,
    context: SessionTaskContext,
  ): Promise<SessionTaskResult>;
}

/**
 * Runs a `delay` call and reports its host UI: the deadline when the wait starts, so hosts can
 * count down, and the elapsed time when it ends.
 */
export async function executeManagedDelay(input: {
  manager: SessionTaskManager;
  scope: TaskScope;
  arguments: JsonObject;
  signal: AbortSignal;
  reportHostUi(hostUi: ToolExecutionHostUi): void;
}): Promise<ToolExecutionOutput> {
  const delayRequest = parseDelayRequest(input.arguments);
  const startedAtUnixMs = Date.now();
  const startedAt = performance.now();
  const task = delayRequest.task_id
    ? input.manager.record(delayRequest.task_id, input.scope)
    : undefined;
  const delay = {
    startedAtUnixMs,
    ...(delayRequest.seconds !== undefined
      ? { deadlineUnixMs: startedAtUnixMs + delayRequest.seconds * 1000 }
      : {}),
    ...(task ? { taskId: task.id, taskKind: task.kind } : {}),
  };
  input.reportHostUi({ delay });
  const result = await input.manager
    .delay(delayRequest, input.scope, input.signal)
    .catch((error: unknown) => {
      input.reportHostUi({ delay: { ...delay, elapsedMs: performance.now() - startedAt } });
      throw error;
    });
  return {
    ...createToolExecutionTextOutput(
      JSON.stringify({
        elapsed_seconds: result.elapsedSeconds,
        ...(result.task
          ? {
              task_id: result.task.id,
              status: result.task.status,
              output_path: result.task.outputPath,
            }
          : {}),
      }),
    ),
    hostUi: { delay: { ...delay, elapsedMs: result.elapsedSeconds * 1000 } },
  };
}

/** Stops a running background task and returns the structured task status payload and host UI. */
export async function executeManagedStopTask(input: {
  manager: SessionTaskManager;
  scope: TaskScope;
  arguments: JsonObject;
}): Promise<ToolExecutionOutput> {
  const taskId = typeof input.arguments.task_id === "string" ? input.arguments.task_id.trim() : "";
  if (!taskId) {
    throw new Error("task_id is required.");
  }
  const task = await input.manager.stop(taskId, input.scope);
  return {
    ...createToolExecutionTextOutput(
      JSON.stringify({
        task_id: task.id,
        status: task.status,
        elapsed_seconds: task.elapsedMs / 1000,
        output_path: task.outputPath,
      }),
    ),
    hostUi: { backgroundTask: task },
  };
}

export function createSessionTaskExecutor<ToolRequest>(
  base: ToolExecutor<ToolRequest>,
  options: SessionTaskExecutorOptions,
): ToolExecutor<ToolRequest> {
  const calls = options.calls ?? new WeakMap<object, ManagedCall>();
  let localForeground = new AbortController();
  const foregroundSignal = (): AbortSignal =>
    options.foregroundAbort ? options.foregroundAbort.signal() : localForeground.signal;
  const abortForeground = (reason: unknown): void => {
    if (options.foregroundAbort) {
      options.foregroundAbort.abort(reason);
      return;
    }
    localForeground.abort(reason);
    localForeground = new AbortController();
  };
  const getCall = (request: ToolRequest): ManagedCall | undefined =>
    typeof request === "object" && request !== null ? calls.get(request) : undefined;
  const rememberCall = (request: ToolRequest, call: ManagedCall): void => {
    if (typeof request === "object" && request !== null) calls.set(request, call);
  };
  const isManaged = (call: ManagedCall | undefined): boolean =>
    call !== undefined && call.name === EXECUTE_TOOL_NAME;
  const overrides: Partial<ToolExecutor<ToolRequest>> = {
    async requestFromFunctionCall(name, argumentsJson) {
      const request = await base.requestFromFunctionCall(name, argumentsJson);
      rememberCall(request, {
        name,
        argumentsJson,
        metadata: {},
      });
      return request;
    },
    attachRequestMetadata(request, metadata) {
      const attached = base.attachRequestMetadata?.(request, metadata) ?? request;
      const call = getCall(request);
      if (call) rememberCall(attached, { ...call, metadata: { ...call.metadata, ...metadata } });
      return attached;
    },
    shouldExecuteInBackground(request) {
      return isManaged(getCall(request)) || (base.shouldExecuteInBackground?.(request) ?? false);
    },
    canExecuteConcurrently(request) {
      return isManaged(getCall(request)) || (base.canExecuteConcurrently?.(request) ?? false);
    },
    abortRunningShell() {
      abortForeground(new Error("Foreground turn stopped."));
    },
    async execute(request) {
      const call = getCall(request);
      if (!call || !isManaged(call)) {
        return base.execute(
          base.attachRequestMetadata?.(request, { signal: foregroundSignal() }) ?? request,
        );
      }

      const toolCallId = call.metadata.toolCallId;
      if (!toolCallId) throw new Error("Managed execution requires a tool call ID.");

      const executeRequest = parseExecuteToolRequest(call.argumentsJson);
      const background = executeRequest.background;
      let detached = false;
      const taskId = await options.manager.launch(
        {
          ...options.scope,
          kind: "execute",
          toolCallId,
          input: executeRequest.code,
          argumentsJson: call.argumentsJson,
        },
        async (context) => {
          const wrappedContext: SessionTaskContext = {
            ...context,
            writeOutput: async (chunk) => {
              await context.writeOutput(chunk);
              if (!detached) {
                await call.metadata.onOutputChunk?.(chunk);
              }
            },
          };
          const result = await options.executeCodeMode(executeRequest, toolCallId, wrappedContext);
          // Always archive the full execution output into the task log file without tool-specific field extraction.
          const archivedOutputText = result.output.fullSummaryText ?? result.output.summaryText;
          if (archivedOutputText) {
            await wrappedContext.writeOutput(
              archivedOutputText.endsWith("\n") ? archivedOutputText : `${archivedOutputText}\n`,
            );
          }
          return result;
        },
        foregroundSignal(),
      );
      const result = await options.manager.initialResult(taskId, options.scope, background);
      detached = result.kind === "background";
      return result.kind === "completed"
        ? {
            ...result.result.output,
            execution: {
              ...result.result.output.execution,
              failed: result.result.failed === true,
              ...(result.result.exitCode !== undefined ? { exitCode: result.result.exitCode } : {}),
            },
          }
        : {
            ...createToolExecutionTextOutput(formatTaskInitialResult(result)),
            hostUi: {
              backgroundTask: result.record,
              backgroundTaskOutput: {
                text: result.outputTail,
                truncated: result.outputTruncated,
              },
            },
          };
    },
  };
  return new Proxy(base, {
    get(target, key) {
      const override: unknown = Reflect.get(overrides, key);
      if (override !== undefined) return override;
      const value: unknown = Reflect.get(target, key);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}
