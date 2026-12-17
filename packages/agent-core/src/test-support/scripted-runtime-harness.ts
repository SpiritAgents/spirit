import { ReadableStream, type ReadableStreamDefaultController } from "node:stream/web";
import { setImmediate } from "node:timers/promises";

import { emptyHookRunResult, type HookRunner } from "../hooks/types.js";
import type { AgentRuntimeOptions } from "../runtime/types.js";
import { assistantToolCallMessageFromState } from "../tool-agent.js";
import { isJsonObject } from "../json-guards.js";
import type {
  AuthorizationDecision,
  JsonObject,
  ToolCallRequest,
  JsonValue,
  LlmMessage,
  LlmStreamEvent,
  LlmTransport,
  PermissionMemoryTarget,
  ToolAgentRoundCompletion,
  ToolExecutionOutput,
  ToolExecutor,
} from "../ports.js";
import {
  cloneLlmMessageContent,
  createLlmMessageContentFromText,
  createToolExecutionTextOutput,
  llmMessageHasImages,
  llmMessageTextContent,
} from "../ports.js";
import type { ToolDefinition } from "../tool-definition.js";
import { userMessageContentMatchesInput } from "../runtime/user-turn-timestamp.js";

export interface ScriptedState {
  messages: JsonValue[];
  steps: number;
}

export interface ScriptedToolRequest {
  name: string;
  argumentsJson: string;
}

type ScriptedSuccess = Extract<ToolAgentRoundCompletion<ScriptedState>, { kind: "success" }>;

export function finalResponse(state: ScriptedState, text: string): ScriptedSuccess {
  return {
    kind: "success",
    result: {
      state: {
        messages: [...state.messages, { role: "assistant", content: text }],
        steps: state.steps + 1,
      },
      step: { kind: "final-response-ready" },
      requestTrace: [],
    },
  };
}

export function toolCalls(
  state: ScriptedState,
  calls: ToolCallRequest[],
  assistantFields: JsonObject = {},
): ScriptedSuccess {
  return {
    kind: "success",
    result: {
      state: {
        messages: [
          ...state.messages,
          {
            role: "assistant",
            content: "",
            ...assistantFields,
            tool_calls: calls.map((call) => ({
              id: call.id,
              type: "function",
              function: { name: call.name, arguments: call.argumentsJson },
            })),
          },
        ],
        steps: state.steps + 1,
      },
      step: { kind: "tool-calls", calls },
      requestTrace: [],
    },
  };
}

export function createScriptedRuntimeOptions(
  transport: Partial<LlmTransport<undefined, ScriptedState>>,
): AgentRuntimeOptions<undefined, ScriptedState, ScriptedToolRequest> {
  return {
    config: undefined,
    llmTransport: {
      async startToolAgentRound() {
        throw new Error("Unexpected model round");
      },
      async compactHistoryManual() {
        throw new Error("Unexpected compaction");
      },
      ...transport,
    },
    toolExecutor: new HostExecutor(),
    createToolAgentState: createScriptedState,
    createContinuationState: (history) => ({
      messages: historyAsPlainApiMessages(history),
      steps: 0,
    }),
    appendToolResultMessage: appendScriptedToolResult,
    appendUserMessage: appendScriptedUserMessage,
    assistantToolCallMessageFromState,
    extractAssistantText: extractScriptedAssistantText,
  };
}

export function createScriptedStream() {
  let controller!: ReadableStreamDefaultController<LlmStreamEvent>;
  const eventStream = new ReadableStream<LlmStreamEvent>({
    start(sink) {
      controller = sink;
    },
  });
  const completion = createDeferred<ToolAgentRoundCompletion<ScriptedState>>();
  let closed = false;
  let cancelled = false;
  function close() {
    if (!closed) controller.close();
    closed = true;
  }
  return {
    start: async () => ({
      eventStream,
      completion: completion.promise,
      cancel() {
        cancelled = true;
        close();
      },
    }),
    get cancelled() {
      return cancelled;
    },
    async send(...events: LlmStreamEvent[]) {
      for (const event of events) controller.enqueue(event);
      // Let the stream consumer enqueue each event before the test polls the runtime.
      await setImmediate();
    },
    async finish(result: ToolAgentRoundCompletion<ScriptedState>) {
      close();
      completion.resolve(result);
      await setImmediate();
    },
  };
}

export function createScriptedHookRunner(overrides: Partial<HookRunner>): HookRunner {
  const run = async () => emptyHookRunResult();
  return {
    runSessionStart: run,
    runSessionEnd: run,
    runSubmitPrompt: run,
    runPreToolUse: run,
    runPostToolUse: run,
    runSubagentStart: run,
    runSubagentEnd: run,
    ...overrides,
  };
}

export function historyAsPlainApiMessages(history: LlmMessage[]): JsonValue[] {
  return history.map((message) => ({
    role: message.role,
    content: llmMessageTextContent(message.content),
    ...(message.toolCallId !== undefined ? { tool_call_id: message.toolCallId } : {}),
    ...(message.toolCalls?.length
      ? {
          tool_calls: message.toolCalls.map((call) => ({
            id: call.id,
            type: "function",
            function: { name: call.name, arguments: call.argumentsJson },
          })),
        }
      : {}),
    ...(message.role === "user" && llmMessageHasImages(message.content)
      ? {
          image_paths: message.content
            .filter((part): part is { type: "image"; path: string } => part.type === "image")
            .map((part) => part.path),
        }
      : {}),
  }));
}

export class SubagentTransport implements LlmTransport<undefined, ScriptedState> {
  private rounds = 0;

  async startToolAgentRound(
    _config: undefined,
    state: ScriptedState,
    _tools: readonly ToolDefinition[],
  ): Promise<ToolAgentRoundCompletion<ScriptedState>> {
    this.rounds += 1;

    if (this.rounds === 1) {
      return {
        kind: "success",
        result: {
          state: {
            messages: [
              ...state.messages,
              {
                role: "assistant",
                content: "Preparing to delegate to the subagent.",
                tool_calls: [
                  {
                    id: "call-subagent",
                    type: "function",
                    function: {
                      name: "subagent",
                      arguments: '{"prompt":"Output: OK, I am the SubAgent, hahaha"}',
                    },
                  },
                ],
              },
            ],
            steps: state.steps + 1,
          },
          step: {
            kind: "tool-calls",
            calls: [
              {
                id: "call-subagent",
                name: "subagent",
                argumentsJson: '{"prompt":"Output: OK, I am the SubAgent, hahaha"}',
              },
            ],
          },
          requestTrace: [{ mode: "subagent-parent-round-1" }],
        },
      };
    }

    if (this.rounds === 2) {
      const delegatedPromptPresent = state.messages.some(
        (message) =>
          isJsonObject(message) &&
          message.role === "user" &&
          typeof message.content === "string" &&
          message.content.includes("Output: OK, I am the SubAgent, hahaha") &&
          !message.content.includes("You are already inside the delegated child session."),
      );
      if (!delegatedPromptPresent) {
        return {
          kind: "failure",
          error: "subagent child round did not receive the delegated user turn.",
          requestTrace: [{ mode: "subagent-child-round-missing-user-turn" }],
        };
      }

      return {
        kind: "success",
        result: {
          state: {
            messages: [
              ...state.messages,
              { role: "assistant", content: "OK, I am the SubAgent, hahaha" },
            ],
            steps: state.steps + 1,
          },
          step: { kind: "final-response-ready" },
          requestTrace: [{ mode: "subagent-child-round" }],
        },
      };
    }

    const toolResultMessage = state.messages.find(
      (message) =>
        isJsonObject(message) &&
        message.role === "tool" &&
        message.tool_call_id === "call-subagent" &&
        typeof message.content === "string",
    );
    if (
      !toolResultMessage ||
      !isJsonObject(toolResultMessage) ||
      typeof toolResultMessage.content !== "string" ||
      !toolResultMessage.content.includes("OK, I am the SubAgent, hahaha")
    ) {
      return {
        kind: "failure",
        error: "subagent parent round did not receive the subagent result.",
        requestTrace: [{ mode: "subagent-parent-round-2-missing-tool-result" }],
      };
    }

    return {
      kind: "success",
      result: {
        state: {
          messages: [...state.messages, { role: "assistant", content: "SUBAGENT_OK" }],
          steps: state.steps + 1,
        },
        step: { kind: "final-response-ready" },
        requestTrace: [{ mode: "subagent-parent-round-2" }],
      },
    };
  }

  async compactHistoryManual(
    _config: undefined,
    history: LlmMessage[],
  ): Promise<{ droppedMessages: number; beforeLength: number; afterLength: number }> {
    return {
      droppedMessages: 0,
      beforeLength: history.length,
      afterLength: history.length,
    };
  }
}

export class HostExecutor implements ToolExecutor<ScriptedToolRequest> {
  toolDefinitionsJson(): ToolDefinition[] {
    return [];
  }

  async parseCommand(message: string): Promise<ScriptedToolRequest> {
    if (message.includes("delete")) {
      return { name: "delete_file", argumentsJson: '{"path":"demo.txt"}' };
    }

    if (message.includes("search")) {
      return { name: "grep", argumentsJson: '{"query":"runtime parity"}' };
    }

    if (message.includes("read")) {
      return { name: "read_file", argumentsJson: '{"path":"demo.txt"}' };
    }

    throw new Error("unknown manual tool command");
  }

  async requestFromFunctionCall(name: string, argumentsJson: string): Promise<ScriptedToolRequest> {
    try {
      const parsed: unknown = JSON.parse(argumentsJson);
      if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
        return { ...(parsed as Record<string, unknown>), name, argumentsJson };
      }
    } catch {
      // Keep raw argumentsJson for malformed-input tests.
    }
    return { name, argumentsJson };
  }

  async authorize(request: ScriptedToolRequest): Promise<AuthorizationDecision> {
    if (request.name === "delete_file") {
      return {
        kind: "need-approval",
        approval: { kind: "delete_file", path: JSON.parse(request.argumentsJson).path },
      };
    }

    return { kind: "allowed" };
  }

  async rememberApproval(
    _target: PermissionMemoryTarget,
    _scope: "session" | "config",
  ): Promise<void> {}

  async execute(request: ScriptedToolRequest): Promise<ToolExecutionOutput> {
    return createToolExecutionTextOutput(`manual output for ${request.name}`);
  }

  shouldExecuteInBackground(request: ScriptedToolRequest): boolean {
    return request.name === "grep";
  }

  backgroundStatusText(request: ScriptedToolRequest): string | undefined {
    if (request.name === "grep") {
      return "Searching: runtime parity";
    }

    return undefined;
  }

  startMcpBackgroundRefresh(): void {}

  mcpStatusSnapshot() {
    return {
      revision: 0,
      state: "idle" as const,
      configuredServers: 0,
      loadedServers: 0,
      cachedTools: 0,
    };
  }

  async addMcpServer(name: string): Promise<string> {
    return `/${name}.json`;
  }

  async listMcpServers(): Promise<never[]> {
    return [];
  }

  async inspectMcpServer(): Promise<never> {
    throw new Error("HostExecutor.inspectMcpServer is not implemented.");
  }

  async listMcpTools(): Promise<never[]> {
    return [];
  }

  async listMcpResources(): Promise<never[]> {
    return [];
  }

  async readMcpResource(_name: string, uri: string): Promise<JsonValue> {
    return {
      contents: [
        {
          uri,
          mimeType: "text/plain",
          text: "resource body",
        },
      ],
    };
  }

  async listCachedMcpPrompts(): Promise<never[]> {
    return [];
  }

  async listMcpPrompts(): Promise<never[]> {
    return [];
  }

  async getMcpPrompt(_name: string, prompt: string): Promise<JsonValue> {
    return {
      messages: [
        {
          role: "system",
          content: `prompt-system:${prompt}`,
        },
        {
          role: "user",
          content: {
            type: "text",
            text: "prompt-user-message",
          },
        },
      ],
    };
  }
}

export function createScriptedState(history: LlmMessage[], userInput: string): ScriptedState {
  const messages: JsonValue[] = [
    { role: "system", content: "scripted-runtime" },
    ...historyAsPlainApiMessages(history),
  ];

  const last = messages.at(-1);
  if (!isJsonObject(last) || last.role !== "user") {
    messages.push({ role: "user", content: userInput });
  }

  return { messages, steps: 0 };
}

export function appendScriptedToolResult(
  state: ScriptedState,
  toolCallId: string,
  content: string,
): ScriptedState {
  return {
    messages: [...state.messages, { role: "tool", tool_call_id: toolCallId, content }],
    steps: state.steps,
  };
}

export function appendScriptedUserMessage(state: ScriptedState, content: string): ScriptedState {
  return {
    messages: [...state.messages, { role: "user", content }],
    steps: state.steps,
  };
}

export function appendScriptedUserLlmMessage(
  state: ScriptedState,
  message: LlmMessage,
): ScriptedState {
  return {
    messages: [
      ...state.messages,
      {
        role: "user",
        content: llmMessageTextContent(message.content),
        ...(llmMessageHasImages(message.content)
          ? {
              image_paths: message.content
                .filter((part): part is { type: "image"; path: string } => part.type === "image")
                .map((part) => part.path),
            }
          : {}),
      },
    ],
    steps: state.steps,
  };
}

export function extractScriptedAssistantText(state: ScriptedState): string | undefined {
  for (let index = state.messages.length - 1; index >= 0; index -= 1) {
    const message = state.messages[index];
    if (
      isJsonObject(message) &&
      message.role === "assistant" &&
      typeof message.content === "string"
    ) {
      return message.content;
    }
  }

  return undefined;
}

export function truncateScriptedStateForContextRetry(state: ScriptedState): {
  state: ScriptedState;
  changed: boolean;
} {
  let changed = false;
  const messages = state.messages.map((message) => {
    if (!isJsonObject(message) || typeof message.content !== "string") {
      return cloneJsonValue(message);
    }

    if (message.role !== "tool" || message.content.length <= 80) {
      return { ...message };
    }

    changed = true;
    return {
      ...message,
      content: `${message.content.slice(0, 40)}...[tool output truncated for context retry]...${message.content.slice(-20)}`,
    };
  });

  return {
    state: {
      messages,
      steps: state.steps,
    },
    changed,
  };
}

export function truncateScriptedHistoryForCompaction(history: LlmMessage[]): {
  history: LlmMessage[];
  changed: boolean;
} {
  let changed = false;
  const nextHistory = history.map((message) => {
    const text = llmMessageTextContent(message.content);
    if (message.role !== "tool") {
      return {
        role: message.role,
        content: cloneLlmMessageContent(message.content),
        ...(message.toolCallId !== undefined ? { toolCallId: message.toolCallId } : {}),
        ...(message.toolCalls !== undefined
          ? {
              toolCalls: message.toolCalls.map((toolCall) => ({
                id: toolCall.id,
                name: toolCall.name,
                argumentsJson: toolCall.argumentsJson,
              })),
            }
          : {}),
      };
    }

    if (text.length <= 200) {
      return {
        role: message.role,
        content: cloneLlmMessageContent(message.content),
        ...(message.toolCallId !== undefined ? { toolCallId: message.toolCallId } : {}),
        ...(message.toolCalls !== undefined
          ? {
              toolCalls: message.toolCalls.map((toolCall) => ({
                id: toolCall.id,
                name: toolCall.name,
                argumentsJson: toolCall.argumentsJson,
              })),
            }
          : {}),
      };
    }

    changed = true;
    return {
      role: message.role,
      content: createLlmMessageContentFromText(
        `${text.slice(0, 120)}...[tool output truncated for context retry]`,
      ),
      ...(message.toolCallId !== undefined ? { toolCallId: message.toolCallId } : {}),
      ...(message.toolCalls !== undefined
        ? {
            toolCalls: message.toolCalls.map((toolCall) => ({
              id: toolCall.id,
              name: toolCall.name,
              argumentsJson: toolCall.argumentsJson,
            })),
          }
        : {}),
    };
  });

  return {
    history: nextHistory,
    changed,
  };
}

export function rebuildScriptedStateAfterCompaction(
  history: LlmMessage[],
  userInput: string,
  retryState: ScriptedState,
): ScriptedState {
  const rebuilt = createScriptedState(history, userInput);
  rebuilt.steps = retryState.steps;

  for (let index = retryState.messages.length - 1; index >= 0; index -= 1) {
    const message = retryState.messages[index];
    if (
      isJsonObject(message) &&
      message.role === "user" &&
      typeof message.content === "string" &&
      userMessageContentMatchesInput(message.content, userInput)
    ) {
      rebuilt.messages.push(
        ...retryState.messages.slice(index + 1).map((item) => cloneJsonValue(item)),
      );
      return rebuilt;
    }
  }

  return {
    messages: retryState.messages.map((message) => cloneJsonValue(message)),
    steps: retryState.steps,
  };
}

export function cloneJsonValue(value: JsonValue): JsonValue {
  if (Array.isArray(value)) {
    return value.map((item) => cloneJsonValue(item));
  }

  if (!isJsonObject(value)) {
    return value;
  }

  return Object.fromEntries(
    Object.entries(value).map(([key, entryValue]) => [key, cloneJsonValue(entryValue)]),
  );
}

export async function* streamFromEvents(events: LlmStreamEvent[]): AsyncIterable<LlmStreamEvent> {
  for (const event of events) {
    await Promise.resolve();
    yield event;
  }
}

export async function flushMicrotasks(rounds = 4): Promise<void> {
  for (let index = 0; index < rounds; index += 1) {
    await Promise.resolve();
  }
}

export function createDeferred<T>(): {
  promise: Promise<T>;
  resolve(value: T): void;
  reject(error: unknown): void;
} {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });

  return {
    promise,
    resolve,
    reject,
  };
}
