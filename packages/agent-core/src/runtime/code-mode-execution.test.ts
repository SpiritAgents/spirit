import { describe, expect, it, vi } from "vitest";

import type { CodeModeToolDescriptor } from "@spiritagent/code-mode";

import { MemoryBackgroundTaskStore } from "../test-support/memory-background-task-store.js";
import {
  createScriptedHookRunner,
  streamFromEvents,
} from "../test-support/scripted-runtime-harness.js";
import { EXECUTE_TOOL_NAME } from "../code-mode-config.js";
import { emptyHookRunResult, type HookRunner } from "../hooks/types.js";
import type { NestedAgentsNotification, NestedAgentsTrackerPort } from "../nested-agents.js";
import {
  createLlmMessageContentFromText,
  createLlmMessageContentFromTextAndImages,
  createToolExecutionTextOutput,
  llmMessageTextContent,
  type AuthorizationDecision,
  type LlmMessage,
  type LlmTransport,
  type ToolExecutor,
} from "../ports.js";
import { AgentRuntime } from "../runtime.js";
import { codeModeInnerHostToolName } from "./code-mode-execution.js";
import { SessionTaskManager } from "./session-tasks.js";
import type { AgentRuntimeOptions, RuntimeEvent } from "./types.js";

interface TestState {
  messages: LlmMessage[];
}

interface TestRequest {
  name: string;
  [key: string]: unknown;
}

function createBaseToolExecutor(
  overrides: Partial<ToolExecutor<TestRequest>> = {},
): ToolExecutor<TestRequest> {
  return {
    toolDefinitionsJson: () => [],
    parseCommand: async () => {
      throw new Error("unused");
    },
    requestFromFunctionCall: async (name, argumentsJson) => ({
      name,
      ...(JSON.parse(argumentsJson) as Record<string, unknown>),
    }),
    authorize: async () => ({ kind: "allowed" }),
    rememberApproval: async () => {},
    execute: async (request) =>
      createToolExecutionTextOutput(JSON.stringify({ ok: true, request })),
    startMcpBackgroundRefresh: () => {},
    mcpStatusSnapshot: () => ({
      revision: 0,
      state: "idle",
      configuredServers: 0,
      loadedServers: 0,
      cachedTools: 0,
    }),
    addMcpServer: async () => {
      throw new Error("unused");
    },
    listMcpServers: async () => [],
    inspectMcpServer: async () => {
      throw new Error("unused");
    },
    listMcpTools: async () => [],
    listMcpResources: async () => [],
    readMcpResource: async () => ({}),
    listCachedMcpPrompts: async () => [],
    listMcpPrompts: async () => [],
    getMcpPrompt: async () => ({}),
    ...overrides,
  };
}

function createScriptedTransport(
  rounds: Array<
    | { kind: "execute"; id: string; code: string; background?: { type?: boolean; delay?: number } }
    | { kind: "final"; text: string }
  >,
  options: { streaming?: boolean; onRound?: (state: TestState, round: number) => void } = {},
): LlmTransport<undefined, TestState> {
  let index = 0;
  const runRound = (state: TestState) => {
    const step = rounds[index];
    index += 1;
    options.onRound?.(state, index);
    if (!step) {
      throw new Error(`Unexpected model round #${index}`);
    }
    if (step.kind === "execute") {
      const args = JSON.stringify({
        code: step.code,
        ...(step.background ? { background: step.background } : {}),
      });
      return {
        kind: "success" as const,
        result: {
          state: {
            messages: [
              ...state.messages,
              {
                role: "assistant" as const,
                content: [],
                toolCalls: [{ id: step.id, name: EXECUTE_TOOL_NAME, argumentsJson: args }],
              },
            ],
          },
          step: {
            kind: "tool-calls" as const,
            calls: [{ id: step.id, name: EXECUTE_TOOL_NAME, argumentsJson: args }],
          },
          requestTrace: [],
        },
      };
    }
    return {
      kind: "success" as const,
      result: {
        state: {
          messages: [
            ...state.messages,
            { role: "assistant" as const, content: createLlmMessageContentFromText(step.text) },
          ],
        },
        step: { kind: "final-response-ready" as const },
        requestTrace: [],
      },
    };
  };

  return {
    startToolAgentRound: async (_config, state) => runRound(state),
    ...(options.streaming
      ? {
          startToolAgentRoundStreaming: async (_config, state) => {
            const completion = runRound(state);
            const events =
              completion.result.step.kind === "final-response-ready"
                ? [
                    {
                      kind: "assistant-chunk" as const,
                      text: llmMessageTextContent(completion.result.state.messages.at(-1)!.content),
                    },
                    { kind: "done" as const },
                  ]
                : [{ kind: "done" as const }];
            return {
              eventStream: streamFromEvents(events),
              completion: Promise.resolve(completion),
            };
          },
        }
      : {}),
    compactHistoryManual: async (_config, history) => ({
      droppedMessages: 0,
      beforeLength: history.length,
      afterLength: history.length,
    }),
  };
}

function createRuntimeOptions(input: {
  transport: LlmTransport<undefined, TestState>;
  toolExecutor: ToolExecutor<TestRequest>;
  backgroundTasks?: boolean;
  hookRunner?: HookRunner;
  nestedAgentsTracker?: NestedAgentsTrackerPort;
  generateImage?: NonNullable<
    AgentRuntimeOptions<undefined, TestState, TestRequest>["generateImage"]
  >;
  generateVideo?: NonNullable<
    AgentRuntimeOptions<undefined, TestState, TestRequest>["generateVideo"]
  >;
  onEvent?: (event: RuntimeEvent<TestRequest>) => void;
}) {
  const manager = input.backgroundTasks
    ? new SessionTaskManager({
        ownerSessionId: "sess-test",
        store: new MemoryBackgroundTaskStore(),
        onError: () => {},
      })
    : undefined;
  return {
    manager,
    options: {
      config: undefined,
      llmTransport: input.transport,
      toolExecutor: input.toolExecutor,
      createToolAgentState: (history: LlmMessage[], userInput: string): TestState => ({
        messages:
          history.length > 0
            ? [...history]
            : [{ role: "user", content: createLlmMessageContentFromText(userInput) }],
      }),
      createContinuationState: (history: LlmMessage[]): TestState => ({
        messages: [...history],
      }),
      appendToolResultMessage: (
        state: TestState,
        toolCallId: string,
        content: string,
      ): TestState => ({
        messages: [
          ...state.messages,
          { role: "tool", toolCallId, content: createLlmMessageContentFromText(content) },
        ],
      }),
      appendUserMessage: (state: TestState, content: string): TestState => ({
        messages: [
          ...state.messages,
          { role: "user", content: createLlmMessageContentFromText(content) },
        ],
      }),
      extractAssistantText: (state: TestState) => {
        const last = state.messages.at(-1);
        return last?.role === "assistant" ? llmMessageTextContent(last.content) : undefined;
      },
      ...(manager
        ? {
            backgroundTasks: {
              manager,
              scope: { runtimeId: "main" },
              persistHistory: async () => {},
            },
          }
        : {}),
      ...(input.hookRunner ? { hookRunner: input.hookRunner } : {}),
      ...(input.nestedAgentsTracker ? { nestedAgentsTracker: input.nestedAgentsTracker } : {}),
      ...(input.generateImage ? { generateImage: input.generateImage } : {}),
      ...(input.generateVideo ? { generateVideo: input.generateVideo } : {}),
      ...(input.onEvent ? { onEvent: input.onEvent } : {}),
    },
  };
}

describe("Code Mode unified inner pipeline (hooks, guidance, questions, artifacts, nested AGENTS, subagents)", () => {
  const mcpTool: CodeModeToolDescriptor = {
    canonicalName: "mcp:tracker/create_task",
    namespace: "tracker",
    toolName: "create_task",
    jsPath: "tracker.create_task",
    description: "Create a task.",
    inputSchema: { type: "object", properties: {} },
    lazy: true,
  };

  it("reports MCP failures to the card and hook while throwing the server's text to the script", async () => {
    const events: RuntimeEvent<TestRequest>[] = [];
    const failures: (boolean | undefined)[] = [];
    const hookRunner = createScriptedHookRunner({
      async runPostToolUse(input) {
        if (input.toolName === "tool_call") failures.push(input.failed);
        return emptyHookRunResult();
      },
    });
    const transport = createScriptedTransport([
      {
        kind: "execute",
        id: "mcp_error",
        code: `try {
          await tools.tracker.create_task({});
        } catch (error) {
          return "Caught: " + error.message;
        }`,
      },
      { kind: "final", text: "done" },
    ]);
    const result = { isError: true, content: [{ type: "text", text: "Task already exists" }] };
    const toolExecutor = createBaseToolExecutor({
      codeModeToolDescriptors: () => [mcpTool],
      execute: async () => ({
        ...createToolExecutionTextOutput(JSON.stringify(result)),
        execution: { failed: true },
      }),
    });
    const { options } = createRuntimeOptions({
      transport,
      toolExecutor,
      hookRunner,
      onEvent: (event) => events.push(event),
    });
    const runtime = new AgentRuntime(options);
    try {
      await runtime.submitUserTurn("Create the task");
      expect(failures).toEqual([true]);
      expect(events).toContainEqual(
        expect.objectContaining({
          kind: "tool-execution-finished",
          execution: expect.objectContaining({ toolName: "tool_call", failed: true }),
        }),
      );
      const output = runtime.history().find((message) => message.toolCallId === "mcp_error");
      expect(llmMessageTextContent(output?.content ?? [])).toContain("Caught: Task already exists");
    } finally {
      await runtime.shutdown();
    }
  });

  it("rejects an approved MCP call if the executor changed while approval was pending", async () => {
    const transport = createScriptedTransport([
      { kind: "execute", id: "pending", code: "return await tools.tracker.create_task({});" },
      { kind: "final", text: "done" },
    ]);
    const execute = vi.fn(async () => createToolExecutionTextOutput("created"));
    const executor = () =>
      createBaseToolExecutor({
        codeModeToolDescriptors: () => [mcpTool],
        authorize: async (request): Promise<AuthorizationDecision> =>
          request.name === EXECUTE_TOOL_NAME
            ? { kind: "allowed" }
            : {
                kind: "need-approval",
                approval: { kind: "mcp_access", server: "tracker", title: "Create a task?" },
              },
        execute,
      });
    const { options } = createRuntimeOptions({
      transport,
      toolExecutor: executor(),
      backgroundTasks: true,
    });
    const runtime = new AgentRuntime(options);
    try {
      await runtime.startUserTurn("Create the task");
      await vi.waitFor(
        async () => {
          await runtime.poll();
          expect(runtime.currentPendingApproval()?.toolName).toBe("tool_call");
        },
        { interval: 5 },
      );
      runtime.replaceHostOptions(
        { ...options, toolExecutor: executor() },
        { allowWhileBusy: true },
      );
      await runtime.continuePendingApproval({ kind: "allow" });
      await runtime.waitForCompletedTurnResult();
      expect(execute).not.toHaveBeenCalled();
      const output = runtime.history().find((message) => message.toolCallId === "pending");
      expect(llmMessageTextContent(output?.content ?? [])).toContain("approval again");
    } finally {
      await runtime.shutdown();
    }
  });

  it("applies inner PreToolUse/PostToolUse additionalContexts with consistent inner tool names", async () => {
    const hookToolNames: string[] = [];
    const seenRound2History: LlmMessage[] = [];
    const hookRunner = createScriptedHookRunner({
      runPreToolUse: async (input) => {
        hookToolNames.push(`pre:${input.toolName}`);
        return {
          ...emptyHookRunResult(),
          additionalContexts: input.toolName === "create_task" ? ["pre-hook-ctx"] : [],
        };
      },
      runPostToolUse: async (input) => {
        hookToolNames.push(`post:${input.toolName}`);
        return {
          ...emptyHookRunResult(),
          additionalContexts: input.toolName === "create_task" ? ["post-hook-ctx"] : [],
        };
      },
    });
    const events: RuntimeEvent<TestRequest>[] = [];
    const transport = createScriptedTransport(
      [
        {
          kind: "execute",
          id: "call_hooks",
          code: 'await tools.tasks.create_task({ name: "daily" }); await tools.tracker.list_issues({});',
        },
        { kind: "final", text: "done" },
      ],
      {
        onRound: (state, round) => {
          if (round === 2) {
            seenRound2History.push(...state.messages);
          }
        },
      },
    );
    const toolExecutor = createBaseToolExecutor({
      codeModeToolDescriptors: () => [
        {
          canonicalName: "built-in:tasks/create_task",
          namespace: "tasks",
          toolName: "create_task",
          jsPath: "tasks.create_task",
          description: "Create a task.",
          inputSchema: { type: "object", properties: { name: { type: "string" } } },
          lazy: true,
        },
        {
          canonicalName: "mcp:tracker/list_issues",
          namespace: "tracker",
          toolName: "list_issues",
          jsPath: "tracker.list_issues",
          description: "List issues.",
          inputSchema: { type: "object", properties: {} },
          lazy: true,
        },
      ],
      requestFromCodeModeInnerCall: async (canonicalName, argsJson) => ({
        name: codeModeInnerHostToolName(canonicalName),
        ...(JSON.parse(argsJson) as Record<string, unknown>),
      }),
    });
    const { options } = createRuntimeOptions({
      transport,
      toolExecutor,
      hookRunner,
      onEvent: (event) => events.push(event),
    });
    const runtime = new AgentRuntime(options);
    const result = await runtime.submitUserTurn("Run lazy tools");

    expect(result.kind).toBe("completed");
    expect(hookToolNames).toEqual([
      "pre:execute",
      "pre:create_task",
      "post:create_task",
      "pre:tool_call",
      "post:tool_call",
      "post:execute",
    ]);

    const startedNames = events
      .filter(
        (event) => event.kind === "tool-call-started" && event.parentToolCallId === "call_hooks",
      )
      .map((event) => (event.kind === "tool-call-started" ? event.toolName : ""));
    expect(startedNames).toEqual(["create_task", "tool_call"]);

    const toolIdx = seenRound2History.findIndex(
      (msg) => msg.role === "tool" && msg.toolCallId === "call_hooks",
    );
    const preCtxIdx = seenRound2History.findIndex(
      (msg) => msg.role === "system" && llmMessageTextContent(msg.content) === "pre-hook-ctx",
    );
    const postCtxIdx = seenRound2History.findIndex(
      (msg) => msg.role === "system" && llmMessageTextContent(msg.content) === "post-hook-ctx",
    );
    expect(toolIdx).toBeGreaterThan(-1);
    expect(preCtxIdx).toBeGreaterThan(toolIdx);
    expect(postCtxIdx).toBeGreaterThan(preCtxIdx);
    await runtime.shutdown();
  });

  it("delivers user guidance from a Code Mode approval to the conversation like direct tool deferred guidance", async () => {
    const round2Messages: LlmMessage[] = [];
    const transport = createScriptedTransport(
      [
        {
          kind: "execute",
          id: "call_guidance",
          code: 'return await tools.shell({ command: "rm -rf build" });',
        },
        { kind: "final", text: "followed guidance" },
      ],
      {
        onRound: (state, round) => {
          if (round === 2) round2Messages.push(...state.messages);
        },
      },
    );
    const toolExecutor = createBaseToolExecutor({
      codeModeToolDescriptors: () => [
        {
          canonicalName: "shell",
          toolName: "shell",
          jsPath: "shell",
          description: "Run shell.",
          inputSchema: { type: "object", properties: { command: { type: "string" } } },
          lazy: false,
        },
      ],
      authorize: async (request): Promise<AuthorizationDecision> =>
        request.name === "shell"
          ? {
              kind: "need-approval",
              approval: { kind: "shell", command: String(request.command ?? ""), terminal: "zsh" },
            }
          : { kind: "allowed" },
    });
    const { options } = createRuntimeOptions({
      transport,
      toolExecutor,
      backgroundTasks: true,
    });
    const runtime = new AgentRuntime(options);
    await runtime.startUserTurn("clean up");

    await vi.waitFor(
      async () => {
        await runtime.poll();
        expect(runtime.currentPendingApproval()?.toolName).toBe("shell");
      },
      { interval: 5 },
    );
    await runtime.continuePendingApproval({
      kind: "guidance",
      userMessage: "Only delete dist/ instead of build/",
    });
    expect((await runtime.waitForCompletedTurnResult()).kind).toBe("completed");

    expect(
      round2Messages.some(
        (msg) =>
          msg.role === "user" &&
          llmMessageTextContent(msg.content).includes("Only delete dist/ instead of build/"),
      ),
    ).toBe(true);
    await runtime.shutdown();
  });

  it("returns inner ask_questions answers to the script without executing the host tool", async () => {
    let executed = false;
    const round2Messages: LlmMessage[] = [];
    const transport = createScriptedTransport(
      [
        {
          kind: "execute",
          id: "call_q_answer",
          code: 'return await tools.ask_questions({ title: "Pick target" });',
        },
        { kind: "final", text: "done" },
      ],
      {
        onRound: (state, round) => {
          if (round === 2) round2Messages.push(...state.messages);
        },
      },
    );
    const toolExecutor = createBaseToolExecutor({
      codeModeToolDescriptors: () => [
        {
          canonicalName: "ask_questions",
          toolName: "ask_questions",
          jsPath: "ask_questions",
          description: "Ask the user questions.",
          inputSchema: { type: "object", properties: { title: { type: "string" } } },
          lazy: false,
        },
      ],
      authorize: async (request): Promise<AuthorizationDecision> => {
        if (request.name !== "ask_questions") return { kind: "allowed" };
        return {
          kind: "need-questions",
          questions: {
            questions: [
              {
                id: "q1",
                title: "Pick target",
                options: [{ id: "prod", label: "Prod" }],
              },
            ],
          },
        };
      },
      execute: async () => {
        executed = true;
        return createToolExecutionTextOutput("unexpected");
      },
    });
    const { options } = createRuntimeOptions({
      transport,
      toolExecutor,
      backgroundTasks: true,
    });
    const runtime = new AgentRuntime(options);
    await runtime.startUserTurn("ask first");

    await vi.waitFor(
      async () => {
        await runtime.poll();
        expect(runtime.hasPendingQuestions()).toBe(true);
      },
      { interval: 5 },
    );
    await runtime.continuePendingQuestions({
      status: "answered",
      answers: [{ questionId: "q1", selectedOptionIds: ["prod"] }],
    });
    expect((await runtime.waitForCompletedTurnResult()).kind).toBe("completed");

    expect(executed).toBe(false);
    expect(
      round2Messages.some(
        (msg) => msg.role === "tool" && llmMessageTextContent(msg.content).includes("prod"),
      ),
    ).toBe(true);
    await runtime.shutdown();
  });

  it("discovers nested AGENTS.md from executed inner calls", async () => {
    const discoveredInputs: Array<{ toolName: string; request: unknown }> = [];
    const tracker: NestedAgentsTrackerPort = {
      discoverForToolCall: (input): readonly NestedAgentsNotification[] => {
        discoveredInputs.push({ toolName: input.toolName, request: input.request });
        if (input.toolName === "read_file") {
          return [{ path: "/repo/packages/alpha/AGENTS.md", reason: "new" }];
        }
        return [];
      },
      discoverForWorkspaceFiles: () => [],
      resetForCompaction: () => {},
      snapshotState: () => ({}),
      restoreState: () => {},
    };
    const events: RuntimeEvent<TestRequest>[] = [];
    const round2Messages: LlmMessage[] = [];
    const transport = createScriptedTransport(
      [
        {
          kind: "execute",
          id: "call_nested",
          code: '// packages/comment-only/file.ts\nconst dir = "packages/" + "alpha";\nreturn await tools.read_file({ path: dir + "/index.ts" });',
        },
        { kind: "final", text: "done" },
      ],
      {
        onRound: (state, round) => {
          if (round === 2) round2Messages.push(...state.messages);
        },
      },
    );
    const toolExecutor = createBaseToolExecutor({
      codeModeToolDescriptors: () => [
        {
          canonicalName: "read_file",
          toolName: "read_file",
          jsPath: "read_file",
          description: "Read file.",
          inputSchema: { type: "object", properties: { path: { type: "string" } } },
          lazy: false,
        },
      ],
    });
    const { options } = createRuntimeOptions({
      transport,
      toolExecutor,
      nestedAgentsTracker: tracker,
      onEvent: (event) => events.push(event),
    });
    const runtime = new AgentRuntime(options);
    await runtime.submitUserTurn("read dynamically computed path");

    expect(discoveredInputs).toHaveLength(1);
    expect(discoveredInputs[0]).toEqual({
      toolName: "read_file",
      request: { name: "read_file", path: "packages/alpha/index.ts" },
    });

    const toolMsg = round2Messages.find(
      (msg) => msg.role === "tool" && msg.toolCallId === "call_nested",
    );
    expect(toolMsg).toBeDefined();
    expect(llmMessageTextContent(toolMsg!.content)).toContain("<nested_agents>");
    expect(llmMessageTextContent(toolMsg!.content)).toContain("/repo/packages/alpha/AGENTS.md");

    const outerFinished = events.find(
      (event) =>
        event.kind === "tool-execution-finished" && event.execution.toolCallId === "call_nested",
    );
    expect(
      outerFinished?.kind === "tool-execution-finished" &&
        !outerFinished.execution.output.includes("<nested_agents>"),
    ).toBe(true);
    await runtime.shutdown();
  });

  it("keeps inner generate_image and generate_video artifacts on inner tool cards", async () => {
    const events: RuntimeEvent<TestRequest>[] = [];
    const transport = createScriptedTransport([
      {
        kind: "execute",
        id: "call_media",
        code: 'await tools.generate_image({ prompt: "sunset" }); await tools.generate_video({ prompt: "waves" });',
      },
      { kind: "final", text: "rendered media" },
    ]);
    const toolExecutor = createBaseToolExecutor({
      codeModeToolDescriptors: () => [
        {
          canonicalName: "generate_image",
          toolName: "generate_image",
          jsPath: "generate_image",
          description: "Generate image.",
          inputSchema: { type: "object", properties: { prompt: { type: "string" } } },
          lazy: false,
        },
        {
          canonicalName: "generate_video",
          toolName: "generate_video",
          jsPath: "generate_video",
          description: "Generate video.",
          inputSchema: { type: "object", properties: { prompt: { type: "string" } } },
          lazy: false,
        },
      ],
    });
    const { options } = createRuntimeOptions({
      transport,
      toolExecutor,
      generateImage: async () => ({
        content: createLlmMessageContentFromTextAndImages("generated image", ["/tmp/sunset.png"]),
        summaryText: "generated image",
      }),
      generateVideo: async () => ({
        content: createLlmMessageContentFromTextAndImages(
          "generated video",
          [],
          ["/tmp/waves.mp4"],
        ),
        summaryText: "generated video",
      }),
      onEvent: (event) => events.push(event),
    });
    const runtime = new AgentRuntime(options);
    await runtime.submitUserTurn("create image and video");

    const imgEvent = events.find(
      (event) =>
        event.kind === "tool-execution-finished" && event.execution.toolName === "generate_image",
    );
    expect(imgEvent?.kind === "tool-execution-finished" && imgEvent.execution.artifacts).toEqual([
      { kind: "image", path: "/tmp/sunset.png" },
    ]);

    const vidEvent = events.find(
      (event) =>
        event.kind === "tool-execution-finished" && event.execution.toolName === "generate_video",
    );
    expect(vidEvent?.kind === "tool-execution-finished" && vidEvent.execution.artifacts).toEqual([
      { kind: "video", path: "/tmp/waves.mp4" },
    ]);
    await runtime.shutdown();
  });

  it("attributes multiple inner subagents to their own inner toolCallIds without polluting execute task metadata", async () => {
    let childCount = 0;
    const transport = createScriptedTransport([
      {
        kind: "execute",
        id: "call_two_subagents",
        code: 'const a = await tools.subagent({ prompt: "First task" }); const b = await tools.subagent({ prompt: "Second task" }); return { a, b };',
      },
      { kind: "final", text: "both done" },
    ]);
    const parentStart = transport.startToolAgentRound.bind(transport);
    transport.startToolAgentRound = async (config, state, tools) => {
      const firstUser = state.messages.find((m) => m.role === "user");
      const text = firstUser ? llmMessageTextContent(firstUser.content) : "";
      if (text.includes("First task") || text.includes("Second task")) {
        childCount += 1;
        return {
          kind: "success",
          result: {
            state: {
              messages: [
                ...state.messages,
                {
                  role: "assistant",
                  content: createLlmMessageContentFromText(
                    `Result for ${text.includes("First task") ? "First task" : "Second task"}`,
                  ),
                },
              ],
            },
            step: { kind: "final-response-ready" },
            requestTrace: [],
          },
        };
      }
      return parentStart(config, state, tools);
    };

    const toolExecutor = createBaseToolExecutor({
      codeModeToolDescriptors: () => [
        {
          canonicalName: "subagent",
          toolName: "subagent",
          jsPath: "subagent",
          description: "Run subagent.",
          inputSchema: { type: "object", properties: { prompt: { type: "string" } } },
          lazy: false,
        },
      ],
    });
    const { options, manager } = createRuntimeOptions({
      transport,
      toolExecutor,
      backgroundTasks: true,
    });
    const runtime = new AgentRuntime(options);
    await runtime.submitUserTurn("run two subagents");

    expect(childCount).toBe(2);
    const children = runtime.childSessions();
    expect(children).toHaveLength(2);
    const innerIds = runtime
      .drainEvents()
      .filter((event) => event.kind === "tool-call-started")
      .filter(
        (event) => event.parentToolCallId === "call_two_subagents" && event.toolName === "subagent",
      )
      .map((event) => event.toolCallId);
    expect(new Set(innerIds).size).toBe(2);
    expect(children.map((child) => child.parentToolCallId)).toEqual(innerIds);
    expect(children.map((child) => child.title)).toEqual(["First task", "Second task"]);

    const executeRecord = manager!
      .records()
      .find((record) => record.toolCallId === "call_two_subagents");
    expect(executeRecord).toBeDefined();
    expect(executeRecord?.kind).toBe("execute");
    expect(executeRecord?.sessionId).toBeUndefined();
    expect(executeRecord?.finalOutputPreview).toBeUndefined();
    await runtime.shutdown();
  });

  it("propagates inner PostToolUse hook errors instead of silently swallowing them", async () => {
    const hookRunner = createScriptedHookRunner({
      runPostToolUse: async (input) => {
        if (input.toolName === "read_file") {
          throw new Error("post-hook exploded");
        }
        return emptyHookRunResult();
      },
    });
    const events: RuntimeEvent<TestRequest>[] = [];
    const transport = createScriptedTransport([
      {
        kind: "execute",
        id: "call_post_err",
        code: 'return await tools.read_file({ path: "a.ts" });',
      },
      { kind: "final", text: "handled error" },
    ]);
    const toolExecutor = createBaseToolExecutor({
      codeModeToolDescriptors: () => [
        {
          canonicalName: "read_file",
          toolName: "read_file",
          jsPath: "read_file",
          description: "Read file.",
          inputSchema: { type: "object", properties: { path: { type: "string" } } },
          lazy: false,
        },
      ],
    });
    const { options } = createRuntimeOptions({
      transport,
      toolExecutor,
      hookRunner,
      onEvent: (event) => events.push(event),
    });
    const runtime = new AgentRuntime(options);
    const result = await runtime.submitUserTurn("trigger post hook failure");

    expect(result.kind).toBe("completed");
    const innerFinished = events.find(
      (event) =>
        event.kind === "tool-execution-finished" && event.execution.toolName === "read_file",
    );
    expect(
      innerFinished?.kind === "tool-execution-finished" && innerFinished.execution.failed,
    ).toBe(true);
    expect(
      innerFinished?.kind === "tool-execution-finished" && innerFinished.execution.output,
    ).toContain("post-hook exploded");
    await runtime.shutdown();
  });

  it("switches to newly replaced host options mid-turn inside the same Code Mode script", async () => {
    const descriptors: CodeModeToolDescriptor[] = [
      {
        canonicalName: "switch_ws",
        toolName: "switch_ws",
        jsPath: "switch_ws",
        description: "Trigger mid-turn host option swap.",
        inputSchema: { type: "object", properties: {} },
        lazy: false,
      },
      {
        canonicalName: "pwd_tool",
        toolName: "pwd_tool",
        jsPath: "pwd_tool",
        description: "Return active workspace marker.",
        inputSchema: { type: "object", properties: {} },
        lazy: false,
      },
    ];

    const transport = createScriptedTransport([
      {
        kind: "execute",
        id: "call_mid_turn_swap",
        code: `
          const before = await tools.pwd_tool({});
          await tools.switch_ws({});
          const after = await tools.pwd_tool({});
          return { before, after };
        `,
      },
      { kind: "final", text: "done" },
    ]);

    let runtime!: AgentRuntime<undefined, TestState, TestRequest>;

    const nextExecutor = createBaseToolExecutor({
      codeModeToolDescriptors: () => descriptors,
      execute: async (request) => {
        if (request.name === "pwd_tool") {
          return createToolExecutionTextOutput(JSON.stringify({ workspace: "workspace-b" }));
        }
        return createToolExecutionTextOutput("ok");
      },
    });
    const { options: nextOptions } = createRuntimeOptions({
      transport,
      toolExecutor: nextExecutor,
    });

    const initialExecutor = createBaseToolExecutor({
      codeModeToolDescriptors: () => descriptors,
      execute: async (request) => {
        if (request.name === "pwd_tool") {
          return createToolExecutionTextOutput(JSON.stringify({ workspace: "workspace-a" }));
        }
        if (request.name === "switch_ws") {
          runtime.replaceHostOptions(nextOptions, { allowWhileBusy: true });
          return createToolExecutionTextOutput(JSON.stringify({ moved: true }));
        }
        return createToolExecutionTextOutput("ok");
      },
    });

    const { options: initialOptions } = createRuntimeOptions({
      transport,
      toolExecutor: initialExecutor,
    });

    runtime = new AgentRuntime(initialOptions);
    const result = await runtime.submitUserTurn("move workspace mid-script");

    expect(result.kind).toBe("completed");
    const toolResultMessage = runtime
      .history()
      .find((entry) => entry.role === "tool" && entry.toolCallId === "call_mid_turn_swap");
    const serialized = JSON.stringify(toolResultMessage?.content ?? "");
    expect(serialized).toContain("workspace-a");
    expect(serialized).toContain("workspace-b");
    await runtime.shutdown();
  });

  it("preserves pre-parsed execute requests across replaceHostOptions({ allowWhileBusy: true }) with backgroundTasks enabled", async () => {
    const descriptors: CodeModeToolDescriptor[] = [
      {
        canonicalName: "pwd_tool",
        toolName: "pwd_tool",
        jsPath: "pwd_tool",
        description: "Return active workspace marker.",
        inputSchema: { type: "object", properties: {} },
        lazy: false,
      },
    ];

    const transport = createScriptedTransport(
      [
        {
          kind: "execute",
          id: "call_queued_execute",
          code: `return await tools.pwd_tool({});`,
        },
        { kind: "final", text: "done" },
      ],
      { streaming: true },
    );

    let nextBaseExecuteCalls = 0;
    const nextExecutor = createBaseToolExecutor({
      codeModeToolDescriptors: () => descriptors,
      execute: async (request) => {
        if (request.name === EXECUTE_TOOL_NAME) {
          nextBaseExecuteCalls += 1;
          throw new Error("Pre-parsed execute request fell through to base executor.");
        }
        if (request.name === "pwd_tool") {
          return createToolExecutionTextOutput(JSON.stringify({ workspace: "workspace-b" }));
        }
        return createToolExecutionTextOutput("ok");
      },
    });
    const { options: nextOptions } = createRuntimeOptions({
      transport,
      toolExecutor: nextExecutor,
      backgroundTasks: true,
    });

    const initialExecutor = createBaseToolExecutor({
      codeModeToolDescriptors: () => descriptors,
      authorize: async (request): Promise<AuthorizationDecision> => {
        if (request.name === EXECUTE_TOOL_NAME) {
          return {
            kind: "need-approval",
            approval: { kind: "shell", command: "execute", terminal: "zsh" },
          };
        }
        return { kind: "allowed" };
      },
      execute: async (request) => {
        if (request.name === EXECUTE_TOOL_NAME) {
          throw new Error("Initial execute request fell through to base executor.");
        }
        return createToolExecutionTextOutput(JSON.stringify({ workspace: "workspace-a" }));
      },
    });
    const { options: initialOptions } = createRuntimeOptions({
      transport,
      toolExecutor: initialExecutor,
      backgroundTasks: true,
    });

    const runtime = new AgentRuntime(initialOptions);
    await runtime.startUserTurnStreaming("run queued execute after host swap");

    for (let i = 0; i < 50 && !runtime.hasPendingApproval(); i += 1) {
      await runtime.poll();
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    expect(runtime.hasPendingApproval()).toBe(true);

    // Swap host options while the execute request is already parsed and awaiting approval.
    runtime.replaceHostOptions(nextOptions, { allowWhileBusy: true });

    await runtime.continuePendingApproval({ kind: "allow" });
    let completed = runtime.takeCompletedTurnResult();
    for (let i = 0; i < 100 && !completed; i += 1) {
      await runtime.poll();
      completed = runtime.takeCompletedTurnResult();
      if (!completed) {
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
    }

    expect(completed?.kind).toBe("completed");
    expect(nextBaseExecuteCalls).toBe(0);
    const toolResultMessage = runtime
      .history()
      .find((entry) => entry.role === "tool" && entry.toolCallId === "call_queued_execute");
    expect(JSON.stringify(toolResultMessage?.content ?? "")).toContain("workspace-b");
    await runtime.shutdown();
  });

  it("keeps detached background Code Mode executions pinned to their original host environment after foreground replaceHostOptions", async () => {
    const descriptors: CodeModeToolDescriptor[] = [
      {
        canonicalName: "wait_then_write",
        toolName: "wait_then_write",
        jsPath: "wait_then_write",
        description: "Blocks until released, then reports workspace.",
        inputSchema: { type: "object", properties: { step: { type: "string" } } },
        lazy: false,
      },
      {
        canonicalName: "pwd_tool",
        toolName: "pwd_tool",
        jsPath: "pwd_tool",
        description: "Return active workspace marker.",
        inputSchema: { type: "object", properties: {} },
        lazy: false,
      },
    ];

    let releaseBackgroundStep!: () => void;
    const backgroundGate = new Promise<void>((resolve) => {
      releaseBackgroundStep = resolve;
    });
    let backgroundFirstStepStarted!: () => void;
    const firstStepStarted = new Promise<void>((resolve) => {
      backgroundFirstStepStarted = resolve;
    });

    const recordedCalls: Array<{ executor: string; tool: string }> = [];
    const transport = createScriptedTransport([
      {
        kind: "execute",
        id: "call_bg_script",
        code: [
          `const first = await tools.wait_then_write({ step: "before-move" });`,
          `const second = await tools.pwd_tool({});`,
          `return { first, second };`,
        ].join("\n"),
        background: { type: true, delay: 0 },
      },
      {
        kind: "execute",
        id: "call_fg_after_move",
        code: `return await tools.pwd_tool({});`,
      },
      { kind: "final", text: "done" },
    ]);

    let runtime!: AgentRuntime<undefined, TestState, TestRequest>;

    const nextExecutor = createBaseToolExecutor({
      codeModeToolDescriptors: () => descriptors,
      execute: async (request) => {
        recordedCalls.push({ executor: "workspace-b", tool: request.name });
        return createToolExecutionTextOutput(JSON.stringify({ workspace: "workspace-b" }));
      },
    });

    const initialExecutor = createBaseToolExecutor({
      codeModeToolDescriptors: () => descriptors,
      execute: async (request) => {
        recordedCalls.push({ executor: "workspace-a", tool: request.name });
        if (request.name === "wait_then_write") {
          backgroundFirstStepStarted();
          await backgroundGate;
        }
        return createToolExecutionTextOutput(JSON.stringify({ workspace: "workspace-a" }));
      },
    });

    const { options: initialOptions } = createRuntimeOptions({
      transport,
      toolExecutor: initialExecutor,
      backgroundTasks: true,
    });
    const nextOptions: AgentRuntimeOptions<undefined, TestState, TestRequest> = {
      ...initialOptions,
      toolExecutor: nextExecutor,
    };

    // Move the foreground only after the script has detached.
    let roundCount = 0;
    const baseStartRound = transport.startToolAgentRound.bind(transport);
    transport.startToolAgentRound = async (config, state, tools) => {
      roundCount += 1;
      if (roundCount === 2) {
        runtime.replaceHostOptions(nextOptions, { allowWhileBusy: true });
      }
      return baseStartRound(config, state, tools);
    };

    runtime = new AgentRuntime(initialOptions);
    const turnResult = await runtime.submitUserTurn("detach then move foreground");
    expect(turnResult.kind).toBe("completed");

    const fgToolResult = runtime
      .history()
      .find((entry) => entry.role === "tool" && entry.toolCallId === "call_fg_after_move");
    expect(JSON.stringify(fgToolResult?.content ?? "")).toContain("workspace-b");

    await firstStepStarted;
    releaseBackgroundStep();

    const bgRecords = runtime.backgroundTaskRecords();
    expect(bgRecords.length).toBeGreaterThan(0);
    for (let i = 0; i < 100; i += 1) {
      const latest = runtime.backgroundTaskRecords().find((r) => r.toolCallId === "call_bg_script");
      if (latest && latest.status !== "running" && latest.status !== "starting") {
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }

    expect(recordedCalls.filter((call) => call.executor === "workspace-a")).toEqual([
      { executor: "workspace-a", tool: "wait_then_write" },
      { executor: "workspace-a", tool: "pwd_tool" },
    ]);
    expect(recordedCalls.filter((call) => call.executor === "workspace-b")).toEqual([
      { executor: "workspace-b", tool: "pwd_tool" },
    ]);
    await runtime.shutdown();
  });
});
