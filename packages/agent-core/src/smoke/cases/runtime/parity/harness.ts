import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type {
  AuthorizationDecision,
  PermissionMemoryTarget,
  ToolExecutionOutput,
  JsonValue,
  LlmMessage,
  LlmStreamEvent,
  LlmTransport,
  StartedToolAgentRound,
  ToolAgentRoundCompletion,
  ToolExecutor,
} from "../../../../ports.js";
import {
  cloneLlmMessageContent,
  createLlmMessageContentFromText,
  createLlmMessageContentFromTextAndImages,
  createToolExecutionTextOutput,
  llmMessageHasImages,
  llmMessageImagePaths,
  llmMessageTextContent,
} from "../../../../ports.js";
import { COMPACT_PROGRESS_TEXT, wrapCompactSummaryBlock } from "../../../../llm-context-block.js";
import {
  AgentRuntime,
  pendingWorkspaceFilesFromInput,
  type RuntimeEvent,
  type RuntimeTurnResult,
} from "../../../../runtime.js";
import { isJsonObject } from "../../../../json-guards.js";
import {
  HostExecutor,
  SubagentTransport,
  appendScriptedToolResult,
  appendScriptedUserLlmMessage,
  appendScriptedUserMessage,
  cloneJsonValue,
  createDeferred,
  createScriptedState,
  extractScriptedAssistantText,
  flushMicrotasks,
  historyAsPlainApiMessages,
  rebuildScriptedStateAfterCompaction,
  streamFromEvents,
  truncateScriptedHistoryForCompaction,
  truncateScriptedStateForContextRetry,
  type ScriptedState,
  type ScriptedToolRequest,
} from "../../../../test-support/scripted-runtime-harness.js";
import type { ToolDefinition } from "../../../../tool-definition.js";
import { userMessageContentMatchesInput } from "../../../../runtime/user-turn-timestamp.js";

const MOCK_COMPACTED_HISTORY_SUMMARY = "compacted history";
const MOCK_COMPACT_SUMMARY_BLOCK = wrapCompactSummaryBlock(MOCK_COMPACTED_HISTORY_SUMMARY);

export {
  HostExecutor,
  SubagentTransport,
  appendScriptedToolResult,
  appendScriptedUserLlmMessage,
  appendScriptedUserMessage,
  cloneJsonValue,
  createDeferred,
  createScriptedState,
  extractScriptedAssistantText,
  flushMicrotasks,
  historyAsPlainApiMessages,
  isJsonObject,
  rebuildScriptedStateAfterCompaction,
  streamFromEvents,
  truncateScriptedHistoryForCompaction,
  truncateScriptedStateForContextRetry,
  type ScriptedState,
  type ScriptedToolRequest,
};

export class ApprovalExecutor implements ToolExecutor<ScriptedToolRequest> {
  executedCalls = 0;

  toolDefinitionsJson(): ToolDefinition[] {
    return [];
  }

  async parseCommand(_message: string): Promise<ScriptedToolRequest> {
    throw new Error("ApprovalExecutor.parseCommand is not implemented.");
  }

  async requestFromFunctionCall(name: string, argumentsJson: string): Promise<ScriptedToolRequest> {
    return { name, argumentsJson };
  }

  async authorize(request: ScriptedToolRequest): Promise<AuthorizationDecision> {
    if (request.name === "create_file") {
      return {
        kind: "need-approval",
        approval: { kind: "create_file", path: "draft.md", contentChars: 12 },
      };
    }

    return { kind: "allowed" };
  }

  async rememberApproval(
    _target: PermissionMemoryTarget,
    _scope: "session" | "config",
  ): Promise<void> {}

  async execute(_request: ScriptedToolRequest): Promise<ToolExecutionOutput> {
    this.executedCalls += 1;
    return createToolExecutionTextOutput("unexpected execution");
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

  async addMcpServer(): Promise<string> {
    throw new Error("ApprovalExecutor.addMcpServer is not implemented.");
  }

  async listMcpServers(): Promise<never[]> {
    return [];
  }

  async inspectMcpServer(): Promise<never> {
    throw new Error("ApprovalExecutor.inspectMcpServer is not implemented.");
  }

  async listMcpTools(): Promise<never[]> {
    return [];
  }

  async listMcpResources(): Promise<never[]> {
    return [];
  }

  async readMcpResource(): Promise<JsonValue> {
    throw new Error("ApprovalExecutor.readMcpResource is not implemented.");
  }

  async listCachedMcpPrompts(): Promise<never[]> {
    return [];
  }

  async listMcpPrompts(): Promise<never[]> {
    return [];
  }

  async getMcpPrompt(): Promise<JsonValue> {
    throw new Error("ApprovalExecutor.getMcpPrompt is not implemented.");
  }
}

export class ApprovalTransport implements LlmTransport<undefined, ScriptedState> {
  rounds = 0;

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
                content: "Preparing to write the file.",
                tool_calls: [
                  {
                    id: "call-write",
                    type: "function",
                    function: {
                      name: "create_file",
                      arguments: '{"path":"demo.txt","content":"x"}',
                    },
                  },
                  {
                    id: "call-search",
                    type: "function",
                    function: {
                      name: "grep",
                      arguments: '{"query":"should-not-run"}',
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
                id: "call-write",
                name: "create_file",
                argumentsJson: '{"path":"demo.txt","content":"x"}',
              },
              {
                id: "call-search",
                name: "grep",
                argumentsJson: '{"query":"should-not-run"}',
              },
            ],
          },
          requestTrace: [{ round: 1 }],
        },
      };
    }

    const hasGuidance = state.messages.some(
      (message) =>
        isJsonObject(message) &&
        message.role === "user" &&
        typeof message.content === "string" &&
        message.content.includes("Do not write the file, just summarize"),
    );
    const hasDeniedTool = state.messages.some(
      (message) =>
        isJsonObject(message) &&
        message.role === "tool" &&
        message.tool_call_id === "call-write" &&
        typeof message.content === "string" &&
        message.content.includes("rejected by user guidance"),
    );
    const hasQueuedToolResult = state.messages.some(
      (message) =>
        isJsonObject(message) &&
        message.role === "tool" &&
        message.tool_call_id === "call-search" &&
        typeof message.content === "string" &&
        message.content === "unexpected execution",
    );

    if (!hasGuidance || !hasDeniedTool || !hasQueuedToolResult) {
      return {
        kind: "failure",
        error: "approval guidance state was not written back correctly.",
        requestTrace: [{ round: this.rounds }],
      };
    }

    return {
      kind: "success",
      result: {
        state: {
          messages: [...state.messages, { role: "assistant", content: "GUIDANCE_OK" }],
          steps: state.steps + 1,
        },
        step: { kind: "final-response-ready" },
        requestTrace: [{ round: this.rounds }],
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

export class CompactExecutor implements ToolExecutor<ScriptedToolRequest> {
  toolDefinitionsJson(): ToolDefinition[] {
    return [];
  }

  async parseCommand(_message: string): Promise<ScriptedToolRequest> {
    throw new Error("CompactExecutor.parseCommand is not implemented.");
  }

  async requestFromFunctionCall(name: string, argumentsJson: string): Promise<ScriptedToolRequest> {
    return { name, argumentsJson };
  }

  async authorize(): Promise<AuthorizationDecision> {
    return { kind: "allowed" };
  }

  async rememberApproval(
    _target: PermissionMemoryTarget,
    _scope: "session" | "config",
  ): Promise<void> {}

  async execute(request: ScriptedToolRequest): Promise<ToolExecutionOutput> {
    return createToolExecutionTextOutput(`search result for ${request.argumentsJson}`);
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

  async addMcpServer(): Promise<string> {
    throw new Error("CompactExecutor.addMcpServer is not implemented.");
  }

  async listMcpServers(): Promise<never[]> {
    return [];
  }

  async inspectMcpServer(): Promise<never> {
    throw new Error("CompactExecutor.inspectMcpServer is not implemented.");
  }

  async listMcpTools(): Promise<never[]> {
    return [];
  }

  async listMcpResources(): Promise<never[]> {
    return [];
  }

  async readMcpResource(): Promise<JsonValue> {
    throw new Error("CompactExecutor.readMcpResource is not implemented.");
  }

  async listCachedMcpPrompts(): Promise<never[]> {
    return [];
  }

  async listMcpPrompts(): Promise<never[]> {
    return [];
  }

  async getMcpPrompt(): Promise<JsonValue> {
    throw new Error("CompactExecutor.getMcpPrompt is not implemented.");
  }
}

export class CompactTransport implements LlmTransport<undefined, ScriptedState> {
  rounds = 0;

  async startToolAgentRound(
    _config: undefined,
    state: ScriptedState,
    _tools: readonly ToolDefinition[],
  ): Promise<ToolAgentRoundCompletion<ScriptedState>> {
    this.rounds += 1;

    const hasToolResult = state.messages.some(
      (message) => isJsonObject(message) && message.role === "tool",
    );
    const hasSummary = state.messages.some(
      (message) =>
        isJsonObject(message) &&
        message.role === "system" &&
        message.content === MOCK_COMPACT_SUMMARY_BLOCK,
    );

    if (!hasToolResult) {
      return {
        kind: "success",
        result: {
          state: {
            messages: [
              ...state.messages,
              {
                role: "assistant",
                content: "Search first.",
                tool_calls: [
                  {
                    id: "call-search",
                    type: "function",
                    function: {
                      name: "grep",
                      arguments: '{"query":"runtime parity"}',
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
                id: "call-search",
                name: "grep",
                argumentsJson: '{"query":"runtime parity"}',
              },
            ],
          },
          requestTrace: [{ round: 1 }],
        },
      };
    }

    if (!hasSummary) {
      return {
        kind: "failure",
        error: "context overflow: too many tokens",
        errorKind: "context-overflow",
        requestTrace: [{ round: 2 }],
      };
    }

    const hasAssistantToolCall = state.messages.some(
      (message) =>
        isJsonObject(message) &&
        message.role === "assistant" &&
        Array.isArray(message.tool_calls) &&
        message.tool_calls.length > 0,
    );

    if (!hasAssistantToolCall) {
      return {
        kind: "failure",
        error: "compact retry did not preserve the assistant tool-call state.",
        requestTrace: [{ round: this.rounds }],
      };
    }

    return {
      kind: "success",
      result: {
        state: {
          messages: [...state.messages, { role: "assistant", content: "COMPACT_OK" }],
          steps: state.steps + 1,
        },
        step: { kind: "final-response-ready" },
        requestTrace: [{ round: this.rounds }],
      },
    };
  }

  async compactHistoryManual(
    _config: undefined,
    history: LlmMessage[],
  ): Promise<{ droppedMessages: number; beforeLength: number; afterLength: number }> {
    const beforeLength = history.length;
    const lastUser = [...history].reverse().find((message) => message.role === "user");
    history.splice(
      0,
      history.length,
      {
        role: "system",
        content: createLlmMessageContentFromText(MOCK_COMPACT_SUMMARY_BLOCK),
      },
      ...(lastUser ? [lastUser] : []),
    );

    return {
      droppedMessages: Math.max(beforeLength - history.length, 0),
      beforeLength,
      afterLength: history.length,
    };
  }
}

export class PollingCompactTransport extends CompactTransport {
  private resolveCompaction: (() => void) | undefined;

  async compactHistoryManual(
    _config: undefined,
    history: LlmMessage[],
  ): Promise<{ droppedMessages: number; beforeLength: number; afterLength: number }> {
    const beforeLength = history.length;

    return new Promise((resolve) => {
      this.resolveCompaction = () => {
        const lastUser = [...history].reverse().find((message) => message.role === "user");
        history.splice(
          0,
          history.length,
          {
            role: "system",
            content: createLlmMessageContentFromText(MOCK_COMPACT_SUMMARY_BLOCK),
          },
          ...(lastUser ? [lastUser] : []),
        );

        resolve({
          droppedMessages: Math.max(beforeLength - history.length, 0),
          beforeLength,
          afterLength: history.length,
        });
      };
    });
  }

  finishCompaction(): void {
    this.resolveCompaction?.();
  }
}

export class ProgressManualCompactionTransport extends CompactTransport {
  private resolveCompaction: (() => void) | undefined;
  private progressCallback: ((message: string) => void) | undefined;

  async compactHistoryManual(
    _config: undefined,
    history: LlmMessage[],
    onProgress?: (message: string) => void,
  ): Promise<{ droppedMessages: number; beforeLength: number; afterLength: number }> {
    const beforeLength = history.length;
    this.progressCallback = onProgress;

    return new Promise((resolve) => {
      this.resolveCompaction = () => {
        this.progressCallback?.(COMPACT_PROGRESS_TEXT);
        const lastUser = [...history].reverse().find((message) => message.role === "user");
        history.splice(
          0,
          history.length,
          {
            role: "system",
            content: createLlmMessageContentFromText(MOCK_COMPACT_SUMMARY_BLOCK),
          },
          ...(lastUser ? [lastUser] : []),
        );

        resolve({
          droppedMessages: Math.max(beforeLength - history.length, 0),
          beforeLength,
          afterLength: history.length,
        });
      };
    });
  }

  finishCompaction(): void {
    this.resolveCompaction?.();
  }
}

export class BackgroundExecutor implements ToolExecutor<ScriptedToolRequest> {
  toolDefinitionsJson(): ToolDefinition[] {
    return [];
  }

  async parseCommand(_message: string): Promise<ScriptedToolRequest> {
    throw new Error("BackgroundExecutor.parseCommand is not implemented.");
  }

  async requestFromFunctionCall(name: string, argumentsJson: string): Promise<ScriptedToolRequest> {
    return { name, argumentsJson };
  }

  async authorize(): Promise<AuthorizationDecision> {
    return { kind: "allowed" };
  }

  async rememberApproval(
    _target: PermissionMemoryTarget,
    _scope: "session" | "config",
  ): Promise<void> {}

  async execute(request: ScriptedToolRequest): Promise<ToolExecutionOutput> {
    await Promise.resolve();
    return createToolExecutionTextOutput(`background result for ${request.argumentsJson}`);
  }

  shouldExecuteInBackground(request: ScriptedToolRequest): boolean {
    return request.name === "grep";
  }

  backgroundStatusText(request: ScriptedToolRequest): string | undefined {
    return request.name === "grep" ? "Searching: runtime parity" : undefined;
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

  async addMcpServer(): Promise<string> {
    throw new Error("BackgroundExecutor.addMcpServer is not implemented.");
  }

  async listMcpServers(): Promise<never[]> {
    return [];
  }

  async inspectMcpServer(): Promise<never> {
    throw new Error("BackgroundExecutor.inspectMcpServer is not implemented.");
  }

  async listMcpTools(): Promise<never[]> {
    return [];
  }

  async listMcpResources(): Promise<never[]> {
    return [];
  }

  async readMcpResource(): Promise<JsonValue> {
    throw new Error("BackgroundExecutor.readMcpResource is not implemented.");
  }

  async listCachedMcpPrompts(): Promise<never[]> {
    return [];
  }

  async listMcpPrompts(): Promise<never[]> {
    return [];
  }

  async getMcpPrompt(): Promise<JsonValue> {
    throw new Error("BackgroundExecutor.getMcpPrompt is not implemented.");
  }
}

export class PollingBackgroundExecutor extends BackgroundExecutor {
  private readonly deferred = createDeferred<ToolExecutionOutput>();

  async execute(_request: ScriptedToolRequest): Promise<ToolExecutionOutput> {
    return this.deferred.promise;
  }

  finish(output: string): void {
    this.deferred.resolve(createToolExecutionTextOutput(output));
  }
}

export class BackgroundTransport implements LlmTransport<undefined, ScriptedState> {
  rounds = 0;

  async startToolAgentRound(
    _config: undefined,
    state: ScriptedState,
    _tools: readonly ToolDefinition[],
  ): Promise<ToolAgentRoundCompletion<ScriptedState>> {
    this.rounds += 1;

    const hasToolResult = state.messages.some(
      (message) =>
        isJsonObject(message) &&
        message.role === "tool" &&
        typeof message.content === "string" &&
        message.content.includes("background result"),
    );

    if (!hasToolResult) {
      return {
        kind: "success",
        result: {
          state: {
            messages: [
              ...state.messages,
              {
                role: "assistant",
                content: "Search in the background first.",
                tool_calls: [
                  {
                    id: "call-background-search",
                    type: "function",
                    function: {
                      name: "grep",
                      arguments: '{"query":"runtime parity"}',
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
                id: "call-background-search",
                name: "grep",
                argumentsJson: '{"query":"runtime parity"}',
              },
            ],
          },
          requestTrace: [{ round: 1 }],
        },
      };
    }

    return {
      kind: "success",
      result: {
        state: {
          messages: [...state.messages, { role: "assistant", content: "BACKGROUND_OK" }],
          steps: state.steps + 1,
        },
        step: { kind: "final-response-ready" },
        requestTrace: [{ round: this.rounds }],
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

export class FinalTextTransport implements LlmTransport<undefined, ScriptedState> {
  private readonly assistantText: string;
  private readonly validateState: ((state: ScriptedState) => void) | undefined;

  constructor(assistantText: string, validateState?: (state: ScriptedState) => void) {
    this.assistantText = assistantText;
    this.validateState = validateState;
  }

  async startToolAgentRound(
    _config: undefined,
    state: ScriptedState,
    _tools: readonly ToolDefinition[],
  ): Promise<ToolAgentRoundCompletion<ScriptedState>> {
    try {
      this.validateState?.(state);
    } catch (error) {
      return {
        kind: "failure",
        error: error instanceof Error ? error.message : String(error),
        requestTrace: [{ messageCount: state.messages.length, steps: state.steps }],
      };
    }

    return {
      kind: "success",
      result: {
        state: {
          messages: [...state.messages, { role: "assistant", content: this.assistantText }],
          steps: state.steps + 1,
        },
        step: { kind: "final-response-ready" },
        requestTrace: [{ assistantText: this.assistantText }],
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

export class ToolImageProjectionTransport implements LlmTransport<undefined, ScriptedState> {
  rounds = 0;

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
            messages: [...state.messages, { role: "assistant", content: "Read the image first." }],
            steps: state.steps + 1,
          },
          step: {
            kind: "tool-calls",
            calls: [
              {
                id: "call-read-image",
                name: "read_file",
                argumentsJson: '{"path":"tool-image.png"}',
              },
            ],
          },
          requestTrace: [{ round: 1 }],
        },
      };
    }

    const hasProjectedImageUserMessage = state.messages.some(
      (message) =>
        isJsonObject(message) &&
        message.role === "user" &&
        typeof message.content === "string" &&
        message.content.includes("[read image]") &&
        Array.isArray(message.image_paths) &&
        message.image_paths.includes("tool-image.png"),
    );
    if (!hasProjectedImageUserMessage) {
      throw new Error(
        "tool image projection smoke did not project the tool image output into the next user message.",
      );
    }

    const hasToolSummary = state.messages.some(
      (message) =>
        isJsonObject(message) &&
        message.role === "tool" &&
        typeof message.content === "string" &&
        message.content.includes("[read image]"),
    );
    if (!hasToolSummary) {
      throw new Error("tool image projection smoke did not preserve the tool result summary.");
    }

    return {
      kind: "success",
      result: {
        state: {
          messages: [...state.messages, { role: "assistant", content: "TOOL_IMAGE_PROJECTION_OK" }],
          steps: state.steps + 1,
        },
        step: { kind: "final-response-ready" },
        requestTrace: [{ round: 2 }],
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

export class StreamingFinalTransport implements LlmTransport<undefined, ScriptedState> {
  async startToolAgentRound(
    _config: undefined,
    _state: ScriptedState,
    _tools: readonly ToolDefinition[],
  ): Promise<ToolAgentRoundCompletion<ScriptedState>> {
    throw new Error("StreamingFinalTransport should use the streaming path.");
  }

  async startToolAgentRoundStreaming(
    _config: undefined,
    state: ScriptedState,
    _tools: readonly ToolDefinition[],
  ): Promise<StartedToolAgentRound<ScriptedState>> {
    return {
      eventStream: streamFromEvents([
        { kind: "thinking-chunk", text: "thinking..." },
        { kind: "assistant-chunk", text: "STREAM_" },
        { kind: "assistant-chunk", text: "OK" },
        { kind: "done" },
      ]),
      completion: (async () => {
        await flushMicrotasks();
        return {
          kind: "success",
          result: {
            state: {
              messages: [...state.messages, { role: "assistant", content: "STREAM_OK" }],
              steps: state.steps + 1,
            },
            step: { kind: "final-response-ready" },
            requestTrace: [{ mode: "streaming-final" }],
          },
        };
      })(),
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

export class WorkspaceContextTransport implements LlmTransport<undefined, ScriptedState> {
  async startToolAgentRound(
    _config: undefined,
    state: ScriptedState,
    _tools: readonly ToolDefinition[],
  ): Promise<ToolAgentRoundCompletion<ScriptedState>> {
    const workspaceMessages = state.messages.flatMap((message) => {
      if (
        !isJsonObject(message) ||
        message.role !== "system" ||
        typeof message.content !== "string" ||
        !message.content.startsWith("[WORKSPACE_FILE]")
      ) {
        return [];
      }

      return [message.content];
    });
    const hasRuntimeContext = workspaceMessages.some(
      (content) =>
        content.includes("path: src/runtime.ts") &&
        content.includes("export const runtime = true;"),
    );
    const hasReadmeContext = workspaceMessages.some(
      (content) => content.includes("path: README.md") && content.includes("hello from readme"),
    );

    if (!hasRuntimeContext || !hasReadmeContext) {
      return {
        kind: "failure",
        error: "workspace file context was not injected into the tool-agent state.",
        requestTrace: [{ workspaceMessages }],
      };
    }

    return {
      kind: "success",
      result: {
        state: {
          messages: [...state.messages, { role: "assistant", content: "WORKSPACE_CONTEXT_OK" }],
          steps: state.steps + 1,
        },
        step: { kind: "final-response-ready" },
        requestTrace: [{ mode: "workspace-context" }],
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

export class StreamingTimeoutTransport implements LlmTransport<undefined, ScriptedState> {
  async startToolAgentRound(
    _config: undefined,
    _state: ScriptedState,
    _tools: readonly ToolDefinition[],
  ): Promise<ToolAgentRoundCompletion<ScriptedState>> {
    throw new Error("StreamingTimeoutTransport should use the streaming path.");
  }

  async startToolAgentRoundStreaming(
    _config: undefined,
    state: ScriptedState,
    _tools: readonly ToolDefinition[],
  ): Promise<StartedToolAgentRound<ScriptedState>> {
    return {
      eventStream: streamFromEvents([{ kind: "assistant-chunk", text: "PARTIAL" }]),
      completion: Promise.resolve({
        kind: "success",
        result: {
          state: {
            messages: [...state.messages, { role: "assistant", content: "PARTIAL" }],
            steps: state.steps + 1,
          },
          step: { kind: "final-response-ready" },
          requestTrace: [{ mode: "stream-timeout" }],
        },
      }),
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

export class StreamingFailureTransport implements LlmTransport<undefined, ScriptedState> {
  async startToolAgentRound(
    _config: undefined,
    _state: ScriptedState,
    _tools: readonly ToolDefinition[],
  ): Promise<ToolAgentRoundCompletion<ScriptedState>> {
    throw new Error("StreamingFailureTransport should use the streaming path.");
  }

  async startToolAgentRoundStreaming(
    _config: undefined,
    _state: ScriptedState,
    _tools: readonly ToolDefinition[],
  ): Promise<StartedToolAgentRound<ScriptedState>> {
    return {
      eventStream: streamFromEvents([]),
      completion: Promise.resolve({
        kind: "failure",
        error: "400 invalid params, invalid chat setting (2013)",
        requestTrace: [{ mode: "streaming-failure" }],
      }),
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

export class StreamingStartRejectTransport implements LlmTransport<undefined, ScriptedState> {
  async startToolAgentRound(
    _config: undefined,
    _state: ScriptedState,
    _tools: readonly ToolDefinition[],
  ): Promise<ToolAgentRoundCompletion<ScriptedState>> {
    throw new Error("StreamingStartRejectTransport should use the streaming path.");
  }

  async startToolAgentRoundStreaming(
    _config: undefined,
    _state: ScriptedState,
    _tools: readonly ToolDefinition[],
  ): Promise<StartedToolAgentRound<ScriptedState>> {
    throw new Error("Video upload failed (400): invalid file");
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

export class StreamingToolRoundTransport implements LlmTransport<undefined, ScriptedState> {
  private resolveCompletion:
    | ((completion: ToolAgentRoundCompletion<ScriptedState>) => void)
    | undefined;

  async startToolAgentRound(
    _config: undefined,
    state: ScriptedState,
    _tools: readonly ToolDefinition[],
  ): Promise<ToolAgentRoundCompletion<ScriptedState>> {
    return {
      kind: "success",
      result: {
        state: {
          messages: [...state.messages, { role: "assistant", content: "TOOL_ROUND_DONE" }],
          steps: state.steps + 1,
        },
        step: { kind: "final-response-ready" },
        requestTrace: [{ mode: "stream-tool-round-sync-fallback" }],
      },
    };
  }

  async startToolAgentRoundStreaming(
    _config: undefined,
    _state: ScriptedState,
    _tools: readonly ToolDefinition[],
  ): Promise<StartedToolAgentRound<ScriptedState>> {
    return {
      eventStream: streamFromEvents([]),
      completion: new Promise<ToolAgentRoundCompletion<ScriptedState>>((resolve) => {
        this.resolveCompletion = resolve;
      }),
      cancel: () => {
        this.resolveCompletion?.({
          kind: "failure",
          error: "cancelled",
          requestTrace: [],
        });
      },
    };
  }

  finish(state: ScriptedState): void {
    this.resolveCompletion?.({
      kind: "success",
      result: {
        state,
        step: {
          kind: "tool-calls",
          calls: [
            {
              id: "call-stream-tool",
              name: "grep",
              argumentsJson: '{"query":"later"}',
            },
          ],
        },
        requestTrace: [{ mode: "stream-tool-round" }],
      },
    });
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

export class StreamingBackgroundRoundTransport implements LlmTransport<undefined, ScriptedState> {
  rounds = 0;

  async startToolAgentRound(
    _config: undefined,
    state: ScriptedState,
    _tools: readonly ToolDefinition[],
  ): Promise<ToolAgentRoundCompletion<ScriptedState>> {
    return {
      kind: "success",
      result: {
        state: {
          messages: [
            ...state.messages,
            { role: "assistant", content: "STREAM_BACKGROUND_SYNC_FALLBACK" },
          ],
          steps: state.steps + 1,
        },
        step: { kind: "final-response-ready" },
        requestTrace: [{ mode: "streaming-background-sync-fallback" }],
      },
    };
  }

  async startToolAgentRoundStreaming(
    _config: undefined,
    state: ScriptedState,
    _tools: readonly ToolDefinition[],
  ): Promise<StartedToolAgentRound<ScriptedState>> {
    this.rounds += 1;

    if (this.rounds === 1) {
      return {
        eventStream: streamFromEvents([]),
        completion: Promise.resolve({
          kind: "success",
          result: {
            state: {
              messages: [
                ...state.messages,
                {
                  role: "assistant",
                  content: "Trigger the background search first.",
                  tool_calls: [
                    {
                      id: "call-stream-background",
                      type: "function",
                      function: {
                        name: "grep",
                        arguments: '{"query":"runtime parity"}',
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
                  id: "call-stream-background",
                  name: "grep",
                  argumentsJson: '{"query":"runtime parity"}',
                },
              ],
            },
            requestTrace: [{ mode: "streaming-background-round-1" }],
          },
        }),
      };
    }

    return {
      eventStream: streamFromEvents([
        { kind: "assistant-chunk", text: "STREAM_BG_" },
        { kind: "assistant-chunk", text: "OK" },
        { kind: "done" },
      ]),
      completion: Promise.resolve({
        kind: "success",
        result: {
          state: {
            messages: [...state.messages, { role: "assistant", content: "STREAM_BG_OK" }],
            steps: state.steps + 1,
          },
          step: { kind: "final-response-ready" },
          requestTrace: [{ mode: "streaming-background-round-2" }],
        },
      }),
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

export class StreamingApprovalExecutor implements ToolExecutor<ScriptedToolRequest> {
  executedCalls = 0;

  toolDefinitionsJson(): ToolDefinition[] {
    return [];
  }

  async parseCommand(_message: string): Promise<ScriptedToolRequest> {
    throw new Error("StreamingApprovalExecutor.parseCommand is not implemented.");
  }

  async requestFromFunctionCall(name: string, argumentsJson: string): Promise<ScriptedToolRequest> {
    return { name, argumentsJson };
  }

  async authorize(request: ScriptedToolRequest): Promise<AuthorizationDecision> {
    if (request.name === "create_file") {
      return {
        kind: "need-approval",
        approval: { kind: "create_file", path: "draft.md", contentChars: 12 },
      };
    }

    return { kind: "allowed" };
  }

  async rememberApproval(
    _target: PermissionMemoryTarget,
    _scope: "session" | "config",
  ): Promise<void> {}

  async execute(request: ScriptedToolRequest): Promise<ToolExecutionOutput> {
    this.executedCalls += 1;
    return createToolExecutionTextOutput(`approved output for ${request.name}`);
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

  async addMcpServer(): Promise<string> {
    throw new Error("StreamingApprovalExecutor.addMcpServer is not implemented.");
  }

  async listMcpServers(): Promise<never[]> {
    return [];
  }

  async inspectMcpServer(): Promise<never> {
    throw new Error("StreamingApprovalExecutor.inspectMcpServer is not implemented.");
  }

  async listMcpTools(): Promise<never[]> {
    return [];
  }

  async listMcpResources(): Promise<never[]> {
    return [];
  }

  async readMcpResource(): Promise<JsonValue> {
    throw new Error("StreamingApprovalExecutor.readMcpResource is not implemented.");
  }

  async listCachedMcpPrompts(): Promise<never[]> {
    return [];
  }

  async listMcpPrompts(): Promise<never[]> {
    return [];
  }

  async getMcpPrompt(): Promise<JsonValue> {
    throw new Error("StreamingApprovalExecutor.getMcpPrompt is not implemented.");
  }
}

export class StreamingApprovalTransport implements LlmTransport<undefined, ScriptedState> {
  rounds = 0;

  async startToolAgentRound(
    _config: undefined,
    state: ScriptedState,
    _tools: readonly ToolDefinition[],
  ): Promise<ToolAgentRoundCompletion<ScriptedState>> {
    return {
      kind: "success",
      result: {
        state: {
          messages: [
            ...state.messages,
            { role: "assistant", content: "STREAM_APPROVAL_SYNC_FALLBACK" },
          ],
          steps: state.steps + 1,
        },
        step: { kind: "final-response-ready" },
        requestTrace: [{ mode: "streaming-approval-sync-fallback" }],
      },
    };
  }

  async startToolAgentRoundStreaming(
    _config: undefined,
    state: ScriptedState,
    _tools: readonly ToolDefinition[],
  ): Promise<StartedToolAgentRound<ScriptedState>> {
    this.rounds += 1;

    if (this.rounds === 1) {
      return {
        eventStream: streamFromEvents([]),
        completion: Promise.resolve({
          kind: "success",
          result: {
            state: {
              messages: [
                ...state.messages,
                {
                  role: "assistant",
                  content: "Request file-write permission first.",
                  tool_calls: [
                    {
                      id: "call-stream-approval",
                      type: "function",
                      function: {
                        name: "create_file",
                        arguments: '{"path":"demo.txt","content":"x"}',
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
                  id: "call-stream-approval",
                  name: "create_file",
                  argumentsJson: '{"path":"demo.txt","content":"x"}',
                },
              ],
            },
            requestTrace: [{ mode: "streaming-approval-round-1" }],
          },
        }),
      };
    }

    const hasApprovedToolResult = state.messages.some(
      (message) =>
        isJsonObject(message) &&
        message.role === "tool" &&
        typeof message.content === "string" &&
        message.content === "approved output for create_file",
    );

    if (!hasApprovedToolResult) {
      return {
        eventStream: streamFromEvents([]),
        completion: Promise.resolve({
          kind: "failure",
          error: "streaming approval resume did not write back the tool result.",
          requestTrace: [{ mode: "streaming-approval-round-2-missing-tool-result" }],
        }),
      };
    }

    return {
      eventStream: streamFromEvents([
        { kind: "assistant-chunk", text: "STREAM_APPROVAL_" },
        { kind: "assistant-chunk", text: "OK" },
        { kind: "done" },
      ]),
      completion: Promise.resolve({
        kind: "success",
        result: {
          state: {
            messages: [...state.messages, { role: "assistant", content: "STREAM_APPROVAL_OK" }],
            steps: state.steps + 1,
          },
          step: { kind: "final-response-ready" },
          requestTrace: [{ mode: "streaming-approval-round-2" }],
        },
      }),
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

export class StreamingApprovalImageExecutor extends StreamingApprovalExecutor {
  override async authorize(request: ScriptedToolRequest): Promise<AuthorizationDecision> {
    if (request.name === "read_file") {
      return {
        kind: "need-approval",
        approval: { kind: "read_path", operation: "read_file", path: "/tmp/image.png" },
      };
    }

    return { kind: "allowed" };
  }

  override async execute(request: ScriptedToolRequest): Promise<ToolExecutionOutput> {
    this.executedCalls += 1;
    if (request.name !== "read_file") {
      return createToolExecutionTextOutput(`approved output for ${request.name}`);
    }

    const summaryText =
      "[read image]\npath: approved-image.png\n\nImage file returned as image input.";
    return {
      summaryText,
      content: createLlmMessageContentFromTextAndImages(summaryText, ["approved-image.png"]),
    };
  }
}

export class StreamingApprovalImageTransport implements LlmTransport<undefined, ScriptedState> {
  rounds = 0;

  async startToolAgentRound(
    _config: undefined,
    state: ScriptedState,
    _tools: readonly ToolDefinition[],
  ): Promise<ToolAgentRoundCompletion<ScriptedState>> {
    return {
      kind: "success",
      result: {
        state: {
          messages: [
            ...state.messages,
            { role: "assistant", content: "STREAM_APPROVAL_IMAGE_SYNC_FALLBACK" },
          ],
          steps: state.steps + 1,
        },
        step: { kind: "final-response-ready" },
        requestTrace: [{ mode: "streaming-approval-image-sync-fallback" }],
      },
    };
  }

  async startToolAgentRoundStreaming(
    _config: undefined,
    state: ScriptedState,
    _tools: readonly ToolDefinition[],
  ): Promise<StartedToolAgentRound<ScriptedState>> {
    this.rounds += 1;

    if (this.rounds === 1) {
      return {
        eventStream: streamFromEvents([]),
        completion: Promise.resolve({
          kind: "success",
          result: {
            state: {
              messages: [
                ...state.messages,
                {
                  role: "assistant",
                  content: "Request image-read permission first.",
                  tool_calls: [
                    {
                      id: "call-stream-approval-image",
                      type: "function",
                      function: {
                        name: "read_file",
                        arguments: '{"path":"approved-image.png"}',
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
                  id: "call-stream-approval-image",
                  name: "read_file",
                  argumentsJson: '{"path":"approved-image.png"}',
                },
              ],
            },
            requestTrace: [{ mode: "streaming-approval-image-round-1" }],
          },
        }),
      };
    }

    const hasApprovedToolResult = state.messages.some(
      (message) =>
        isJsonObject(message) &&
        message.role === "tool" &&
        typeof message.content === "string" &&
        message.content.includes("[read image]") &&
        message.content.includes("approved-image.png"),
    );
    if (!hasApprovedToolResult) {
      return {
        eventStream: streamFromEvents([]),
        completion: Promise.resolve({
          kind: "failure",
          error: "streaming approval image resume did not write back the image tool result.",
          requestTrace: [{ mode: "streaming-approval-image-round-2-missing-tool-result" }],
        }),
      };
    }

    const hasProjectedImageUserMessage = state.messages.some(
      (message) =>
        isJsonObject(message) &&
        message.role === "user" &&
        typeof message.content === "string" &&
        message.content.includes("[read image]") &&
        Array.isArray(message.image_paths) &&
        message.image_paths.includes("approved-image.png"),
    );
    if (!hasProjectedImageUserMessage) {
      return {
        eventStream: streamFromEvents([]),
        completion: Promise.resolve({
          kind: "failure",
          error:
            "streaming approval image resume did not project the image tool output into the next user message.",
          requestTrace: [{ mode: "streaming-approval-image-round-2-missing-projection" }],
        }),
      };
    }

    return {
      eventStream: streamFromEvents([
        { kind: "assistant-chunk", text: "STREAM_APPROVAL_IMAGE_" },
        { kind: "assistant-chunk", text: "OK" },
        { kind: "done" },
      ]),
      completion: Promise.resolve({
        kind: "success",
        result: {
          state: {
            messages: [
              ...state.messages,
              { role: "assistant", content: "STREAM_APPROVAL_IMAGE_OK" },
            ],
            steps: state.steps + 1,
          },
          step: { kind: "final-response-ready" },
          requestTrace: [{ mode: "streaming-approval-image-round-2" }],
        },
      }),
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

export class StreamingApprovalGuidanceTransport implements LlmTransport<undefined, ScriptedState> {
  rounds = 0;

  async startToolAgentRound(
    _config: undefined,
    state: ScriptedState,
    _tools: readonly ToolDefinition[],
  ): Promise<ToolAgentRoundCompletion<ScriptedState>> {
    return {
      kind: "success",
      result: {
        state: {
          messages: [
            ...state.messages,
            { role: "assistant", content: "STREAM_GUIDANCE_SYNC_FALLBACK" },
          ],
          steps: state.steps + 1,
        },
        step: { kind: "final-response-ready" },
        requestTrace: [{ mode: "streaming-guidance-sync-fallback" }],
      },
    };
  }

  async startToolAgentRoundStreaming(
    _config: undefined,
    state: ScriptedState,
    _tools: readonly ToolDefinition[],
  ): Promise<StartedToolAgentRound<ScriptedState>> {
    this.rounds += 1;

    if (this.rounds === 1) {
      return {
        eventStream: streamFromEvents([]),
        completion: Promise.resolve({
          kind: "success",
          result: {
            state: {
              messages: [
                ...state.messages,
                {
                  role: "assistant",
                  content: "Request file-write permission first.",
                  tool_calls: [
                    {
                      id: "call-stream-guidance-write",
                      type: "function",
                      function: {
                        name: "create_file",
                        arguments: '{"path":"demo.txt","content":"x"}',
                      },
                    },
                    {
                      id: "call-stream-guidance-search",
                      type: "function",
                      function: {
                        name: "grep",
                        arguments: '{"query":"should-not-run"}',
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
                  id: "call-stream-guidance-write",
                  name: "create_file",
                  argumentsJson: '{"path":"demo.txt","content":"x"}',
                },
                {
                  id: "call-stream-guidance-search",
                  name: "grep",
                  argumentsJson: '{"query":"should-not-run"}',
                },
              ],
            },
            requestTrace: [{ mode: "streaming-guidance-round-1" }],
          },
        }),
      };
    }

    const hasGuidance = state.messages.some(
      (message) =>
        isJsonObject(message) &&
        message.role === "user" &&
        typeof message.content === "string" &&
        message.content.includes("Do not write the file, just summarize"),
    );
    const hasDeniedToolResult = state.messages.some(
      (message) =>
        isJsonObject(message) &&
        message.role === "tool" &&
        message.tool_call_id === "call-stream-guidance-write" &&
        typeof message.content === "string" &&
        message.content.includes("rejected by user guidance"),
    );
    const hasQueuedToolResult = state.messages.some(
      (message) =>
        isJsonObject(message) &&
        message.role === "tool" &&
        message.tool_call_id === "call-stream-guidance-search" &&
        typeof message.content === "string" &&
        message.content === "approved output for grep",
    );

    if (!hasGuidance || !hasDeniedToolResult || !hasQueuedToolResult) {
      return {
        eventStream: streamFromEvents([]),
        completion: Promise.resolve({
          kind: "failure",
          error: "streaming guidance resume did not correctly continue the queued tools.",
          requestTrace: [{ mode: "streaming-guidance-round-2-missing-tool-results" }],
        }),
      };
    }

    return {
      eventStream: streamFromEvents([
        { kind: "assistant-chunk", text: "STREAM_GUIDANCE_" },
        { kind: "assistant-chunk", text: "OK" },
        { kind: "done" },
      ]),
      completion: Promise.resolve({
        kind: "success",
        result: {
          state: {
            messages: [...state.messages, { role: "assistant", content: "STREAM_GUIDANCE_OK" }],
            steps: state.steps + 1,
          },
          step: { kind: "final-response-ready" },
          requestTrace: [{ mode: "streaming-guidance-round-2" }],
        },
      }),
      cancel: () => {},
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

export class StreamingCompactionTransport implements LlmTransport<undefined, ScriptedState> {
  rounds = 0;
  private resolveCompaction: (() => void) | undefined;

  async startToolAgentRound(
    _config: undefined,
    state: ScriptedState,
    _tools: readonly ToolDefinition[],
  ): Promise<ToolAgentRoundCompletion<ScriptedState>> {
    return {
      kind: "success",
      result: {
        state: {
          messages: [
            ...state.messages,
            { role: "assistant", content: "STREAM_COMPACT_SYNC_FALLBACK" },
          ],
          steps: state.steps + 1,
        },
        step: { kind: "final-response-ready" },
        requestTrace: [{ mode: "streaming-compact-sync-fallback" }],
      },
    };
  }

  async startToolAgentRoundStreaming(
    _config: undefined,
    state: ScriptedState,
    _tools: readonly ToolDefinition[],
  ): Promise<StartedToolAgentRound<ScriptedState>> {
    this.rounds += 1;

    if (this.rounds === 1) {
      return {
        eventStream: streamFromEvents([
          { kind: "assistant-chunk", text: "PARTIAL_BEFORE_COMPACT" },
          {
            kind: "error",
            error: "context overflow: streaming too large",
            errorKind: "context-overflow",
          },
        ]),
        completion: Promise.resolve({
          kind: "failure",
          error: "context overflow: streaming too large",
          errorKind: "context-overflow",
          requestTrace: [{ mode: "streaming-compact-round-1" }],
        }),
      };
    }

    return {
      eventStream: streamFromEvents([
        { kind: "assistant-chunk", text: "STREAM_COMPACT_" },
        { kind: "assistant-chunk", text: "OK" },
        { kind: "done" },
      ]),
      completion: Promise.resolve({
        kind: "success",
        result: {
          state: {
            messages: [...state.messages, { role: "assistant", content: "STREAM_COMPACT_OK" }],
            steps: state.steps + 1,
          },
          step: { kind: "final-response-ready" },
          requestTrace: [{ mode: "streaming-compact-round-2" }],
        },
      }),
    };
  }

  async compactHistoryManual(
    _config: undefined,
    history: LlmMessage[],
  ): Promise<{ droppedMessages: number; beforeLength: number; afterLength: number }> {
    const beforeLength = history.length;

    return new Promise((resolve) => {
      this.resolveCompaction = () => {
        const lastUser = [...history].reverse().find((message) => message.role === "user");
        history.splice(
          0,
          history.length,
          {
            role: "system",
            content: createLlmMessageContentFromText(MOCK_COMPACT_SUMMARY_BLOCK),
          },
          ...(lastUser ? [lastUser] : []),
        );

        resolve({
          droppedMessages: Math.max(beforeLength - history.length, 0),
          beforeLength,
          afterLength: history.length,
        });
      };
    });
  }

  finishCompaction(): void {
    this.resolveCompaction?.();
  }
}

export class ToolImageProjectionExecutor extends HostExecutor {
  override async execute(request: ScriptedToolRequest): Promise<ToolExecutionOutput> {
    if (request.name !== "read_file") {
      return super.execute(request);
    }

    const summaryText = "[read image]\npath: tool-image.png\n\nImage file returned as image input.";
    return {
      summaryText,
      content: createLlmMessageContentFromTextAndImages(summaryText, ["tool-image.png"]),
    };
  }
}

export class PollingManualBackgroundExecutor extends HostExecutor {
  private readonly deferred = createDeferred<ToolExecutionOutput>();

  async execute(request: ScriptedToolRequest): Promise<ToolExecutionOutput> {
    if (request.name === "grep") {
      return this.deferred.promise;
    }

    return super.execute(request);
  }

  finish(output: string): void {
    this.deferred.resolve(createToolExecutionTextOutput(output));
  }
}

export {
  mkdir,
  mkdtemp,
  rm,
  writeFile,
  tmpdir,
  join,
  AgentRuntime,
  pendingWorkspaceFilesFromInput,
  userMessageContentMatchesInput,
  cloneLlmMessageContent,
  createLlmMessageContentFromText,
  createLlmMessageContentFromTextAndImages,
  createToolExecutionTextOutput,
  llmMessageHasImages,
  llmMessageImagePaths,
  llmMessageTextContent,
};
export type { JsonValue, LlmMessage, LlmStreamEvent, RuntimeEvent, RuntimeTurnResult };

export type RuntimeParityCaseResult = Record<string, unknown>;
