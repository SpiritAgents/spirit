import assert from "node:assert/strict";
import { describe, expect, it } from "vitest";

import type { CodeModeToolDescriptor } from "@spiritagent/code-mode";

import type { BackgroundTaskRecord, BackgroundTaskStore } from "../background-tasks.js";
import { EXECUTE_TOOL_NAME } from "../code-mode-config.js";
import type { HookRunResult, HookRunner } from "../hooks/types.js";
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

function createMemoryTaskStore(): BackgroundTaskStore {
  const records = new Map<string, BackgroundTaskRecord>();
  const outputs = new Map<string, string>();
  let nextId = 0;
  return {
    async create(input) {
      const id = `task_${String(++nextId).padStart(4, "0")}`;
      const now = Date.now();
      const record: BackgroundTaskRecord = {
        version: 1,
        id,
        ...input,
        owner: { id: "test-owner", pid: process.pid },
        status: "starting",
        background: false,
        outputPath: `/tmp/${id}.log`,
        startedAtUnixMs: now,
        updatedAtUnixMs: now,
        elapsedMs: 0,
      };
      records.set(id, structuredClone(record));
      outputs.set(id, "");
      return structuredClone(record);
    },
    async save(record) {
      records.set(record.id, structuredClone(record));
    },
    async appendOutput(taskId, text) {
      outputs.set(taskId, (outputs.get(taskId) ?? "") + text);
    },
    async readOutputTail(taskId, maxChars) {
      return (outputs.get(taskId) ?? "").slice(-maxChars);
    },
    async list() {
      return [...records.values()].map((entry) => structuredClone(entry));
    },
  };
}

function emptyHookResult(overrides: Partial<HookRunResult> = {}): HookRunResult {
  return {
    records: [],
    denied: false,
    permission: undefined,
    userMessage: undefined,
    agentMessage: undefined,
    updatedInput: undefined,
    additionalContexts: [],
    followupMessage: undefined,
    ...overrides,
  };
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
): { transport: LlmTransport<undefined, TestState>; roundCount: () => number } {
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

  const transport: LlmTransport<undefined, TestState> = {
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
              eventStream: (async function* () {
                for (const event of events) {
                  yield event;
                }
              })(),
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

  return { transport, roundCount: () => index };
}

function createRuntimeOptions(input: {
  transport: LlmTransport<undefined, TestState>;
  toolExecutor: ToolExecutor<TestRequest>;
  backgroundTasks?: boolean;
  hookRunner?: HookRunner;
  nestedAgentsTracker?: NestedAgentsTrackerPort;
  generateImage?: AgentRuntime<undefined, TestState, TestRequest> extends never
    ? never
    : NonNullable<
        ConstructorParameters<
          typeof AgentRuntime<undefined, TestState, TestRequest>
        >[0]["generateImage"]
      >;
  generateVideo?: NonNullable<
    ConstructorParameters<
      typeof AgentRuntime<undefined, TestState, TestRequest>
    >[0]["generateVideo"]
  >;
  onEvent?: (event: RuntimeEvent<TestRequest>) => void;
}) {
  const manager = input.backgroundTasks
    ? new SessionTaskManager({
        ownerSessionId: "sess-test",
        store: createMemoryTaskStore(),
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

async function drainUntilIdle(
  runtime: AgentRuntime<undefined, TestState, TestRequest>,
  maxTicks = 80,
): Promise<void> {
  for (let tick = 0; tick < maxTicks && runtime.isBusy(); tick += 1) {
    await runtime.poll();
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

describe("codeModeInnerHostToolName (C7)", () => {
  it("reports built-in lazy tools under their own name and MCP lazy tools under tool_call", () => {
    assert.equal(codeModeInnerHostToolName("read_file"), "read_file");
    assert.equal(
      codeModeInnerHostToolName("built-in:automations/create_automation"),
      "create_automation",
    );
    assert.equal(codeModeInnerHostToolName("mcp:github/list_issues"), "tool_call");
  });
});

describe("Code Mode inner finish_task + loop mode (C1)", () => {
  it.each([
    { label: "sync without backgroundTasks", streaming: false, backgroundTasks: false },
    { label: "sync with backgroundTasks", streaming: false, backgroundTasks: true },
    { label: "streaming with backgroundTasks", streaming: true, backgroundTasks: true },
  ])(
    "ends loop mode on inner tools.finish_task ($label)",
    async ({ streaming, backgroundTasks }) => {
      const events: RuntimeEvent<TestRequest>[] = [];
      const { transport, roundCount } = createScriptedTransport(
        [
          {
            kind: "execute",
            id: "call_exec_1",
            code: 'await tools.finish_task({ summary: "Verified everything" });',
          },
          { kind: "final", text: "should never reach a second round" },
        ],
        { streaming },
      );
      const toolExecutor = createBaseToolExecutor({
        codeModeToolDescriptors: () => [
          {
            canonicalName: "finish_task",
            toolName: "finish_task",
            jsPath: "finish_task",
            description: "Complete loop.",
            inputSchema: { type: "object", properties: { summary: { type: "string" } } },
            lazy: false,
          },
        ],
      });
      const { options } = createRuntimeOptions({
        transport,
        toolExecutor,
        backgroundTasks,
        onEvent: (event) => events.push(event),
      });
      const runtime = new AgentRuntime(options);
      runtime.setLoopEnabled(true);

      let result;
      if (streaming) {
        await runtime.startUserTurnStreaming("Complete the task");
        await drainUntilIdle(runtime);
        result = runtime.takeCompletedTurnResult();
      } else {
        result = await runtime.submitUserTurn("Complete the task");
      }

      expect(roundCount()).toBe(1);
      expect(result?.kind).toBe("completed");
      expect(result?.kind === "completed" ? result.assistantText : "").toBe("Verified everything");

      const started = events.find(
        (event) => event.kind === "tool-call-started" && event.toolName === "finish_task",
      );
      expect(started).toMatchObject({
        kind: "tool-call-started",
        toolCallId: "call_exec_1#cm1",
        toolName: "finish_task",
        parentToolCallId: "call_exec_1",
      });

      const finished = events.find(
        (event) =>
          event.kind === "tool-execution-finished" && event.execution.toolName === "finish_task",
      );
      expect(finished).toMatchObject({
        kind: "tool-execution-finished",
        execution: {
          toolCallId: "call_exec_1#cm1",
          toolName: "finish_task",
          output: "Verified everything",
          failed: false,
        },
      });
      expect(
        result?.toolExecutions.some(
          (execution) =>
            execution.toolCallId === "call_exec_1#cm1" &&
            execution.toolName === "finish_task" &&
            execution.output === "Verified everything",
        ),
      ).toBe(true);
      await runtime.shutdown();
    },
  );

  it("uses the legacy default output when tools.finish_task summary is omitted", async () => {
    const events: RuntimeEvent<TestRequest>[] = [];
    const { transport } = createScriptedTransport([
      { kind: "execute", id: "call_exec_default", code: "await tools.finish_task({});" },
    ]);
    const toolExecutor = createBaseToolExecutor({
      codeModeToolDescriptors: () => [
        {
          canonicalName: "finish_task",
          toolName: "finish_task",
          jsPath: "finish_task",
          description: "Complete loop.",
          inputSchema: { type: "object", properties: { summary: { type: "string" } } },
          lazy: false,
        },
      ],
    });
    const { options } = createRuntimeOptions({
      transport,
      toolExecutor,
      backgroundTasks: true,
      onEvent: (event) => events.push(event),
    });
    const runtime = new AgentRuntime(options);
    runtime.setLoopEnabled(true);

    const result = await runtime.submitUserTurn("Finish with default summary");
    expect(result.kind).toBe("completed");
    expect(result.kind === "completed" ? result.assistantText : "").toBe("Task marked complete.");
    const finished = events.find(
      (event) =>
        event.kind === "tool-execution-finished" && event.execution.toolName === "finish_task",
    );
    expect(finished?.kind === "tool-execution-finished" && finished.execution.output).toBe(
      "Task marked complete.",
    );
    await runtime.shutdown();
  });

  it("does not end loop mode if the execute script fails after calling finish_task", async () => {
    const { transport, roundCount } = createScriptedTransport([
      {
        kind: "execute",
        id: "call_exec_fail",
        code: 'await tools.finish_task({ summary: "nope" }); throw new Error("boom");',
      },
      {
        kind: "execute",
        id: "call_exec_ok",
        code: 'await tools.finish_task({ summary: "recovered" });',
      },
    ]);
    const toolExecutor = createBaseToolExecutor({
      codeModeToolDescriptors: () => [
        {
          canonicalName: "finish_task",
          toolName: "finish_task",
          jsPath: "finish_task",
          description: "Complete loop.",
          inputSchema: { type: "object", properties: { summary: { type: "string" } } },
          lazy: false,
        },
      ],
    });
    const { options } = createRuntimeOptions({
      transport,
      toolExecutor,
      backgroundTasks: true,
    });
    const runtime = new AgentRuntime(options);
    runtime.setLoopEnabled(true);

    const result = await runtime.submitUserTurn("Recover from failure");
    expect(roundCount()).toBe(2);
    expect(result.kind).toBe("completed");
    expect(result.kind === "completed" ? result.assistantText : "").toBe("recovered");
    await runtime.shutdown();
  });
});

describe("Code Mode unified inner pipeline (hooks, guidance, questions, artifacts, nested AGENTS, subagents)", () => {
  it("applies inner PreToolUse/PostToolUse additionalContexts and uses consistent C7 tool names", async () => {
    const hookToolNames: string[] = [];
    const seenRound2History: LlmMessage[] = [];
    const hookRunner: HookRunner = {
      runSessionStart: async () => emptyHookResult(),
      runSessionEnd: async () => emptyHookResult(),
      runSubmitPrompt: async () => emptyHookResult(),
      runPreToolUse: async (input) => {
        hookToolNames.push(`pre:${input.toolName}`);
        return emptyHookResult({
          additionalContexts: input.toolName === "create_automation" ? ["pre-hook-ctx"] : [],
        });
      },
      runPostToolUse: async (input) => {
        hookToolNames.push(`post:${input.toolName}`);
        return emptyHookResult({
          additionalContexts: input.toolName === "create_automation" ? ["post-hook-ctx"] : [],
        });
      },
      runSubagentStart: async () => emptyHookResult(),
      runSubagentEnd: async () => emptyHookResult(),
    };
    const events: RuntimeEvent<TestRequest>[] = [];
    const { transport } = createScriptedTransport(
      [
        {
          kind: "execute",
          id: "call_hooks",
          code: 'await tools.automations.create_automation({ name: "daily" }); await tools.github.list_issues({});',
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
          canonicalName: "built-in:automations/create_automation",
          namespace: "automations",
          toolName: "create_automation",
          jsPath: "automations.create_automation",
          description: "Create automation.",
          inputSchema: { type: "object", properties: { name: { type: "string" } } },
          lazy: true,
        },
        {
          canonicalName: "mcp:github/list_issues",
          namespace: "github",
          toolName: "list_issues",
          jsPath: "github.list_issues",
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
      "pre:create_automation",
      "post:create_automation",
      "pre:tool_call",
      "post:tool_call",
      "post:execute",
    ]);

    // Lifecycle events also use "create_automation" for built-in lazy and "tool_call" for MCP lazy.
    const startedNames = events
      .filter(
        (event) => event.kind === "tool-call-started" && event.parentToolCallId === "call_hooks",
      )
      .map((event) => (event.kind === "tool-call-started" ? event.toolName : ""));
    expect(startedNames).toEqual(["create_automation", "tool_call"]);

    // Additional contexts must arrive AFTER the execute tool result, never breaking tool pairing.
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
    const { transport } = createScriptedTransport(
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

    for (let tick = 0; tick < 50 && !runtime.hasPendingApproval(); tick += 1) {
      await runtime.poll();
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    expect(runtime.currentPendingApproval()?.toolName).toBe("shell");
    await runtime.continuePendingApproval({
      kind: "guidance",
      userMessage: "Only delete dist/ instead of build/",
    });
    await drainUntilIdle(runtime);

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
    const { transport } = createScriptedTransport(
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

    for (let tick = 0; tick < 50 && !runtime.hasPendingQuestions(); tick += 1) {
      await runtime.poll();
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    expect(runtime.hasPendingQuestions()).toBe(true);
    await runtime.continuePendingQuestions({
      status: "answered",
      answers: [{ questionId: "q1", selectedOptionIds: ["prod"] }],
    });
    await drainUntilIdle(runtime);

    expect(executed).toBe(false);
    expect(
      round2Messages.some(
        (msg) => msg.role === "tool" && llmMessageTextContent(msg.content).includes("prod"),
      ),
    ).toBe(true);
    await runtime.shutdown();
  });

  it("drives nested AGENTS.md discovery from exact inner calls, not script regex", async () => {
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
    const { transport } = createScriptedTransport(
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
    const { transport } = createScriptedTransport([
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
    const { transport } = createScriptedTransport([
      {
        kind: "execute",
        id: "call_two_subagents",
        code: 'const a = await tools.subagent({ prompt: "First task" }); const b = await tools.subagent({ prompt: "Second task" }); return { a, b };',
      },
      { kind: "final", text: "both done" },
    ]);
    // Override startToolAgentRoundStreaming for child subagent runtimes.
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
    expect(children.map((child) => child.parentToolCallId)).toEqual([
      "call_two_subagents#cm1",
      "call_two_subagents#cm2",
    ]);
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
    const hookRunner: HookRunner = {
      runSessionStart: async () => emptyHookResult(),
      runSessionEnd: async () => emptyHookResult(),
      runSubmitPrompt: async () => emptyHookResult(),
      runPreToolUse: async () => emptyHookResult(),
      runPostToolUse: async (input) => {
        if (input.toolName === "read_file") {
          throw new Error("post-hook exploded");
        }
        return emptyHookResult();
      },
      runSubagentStart: async () => emptyHookResult(),
      runSubagentEnd: async () => emptyHookResult(),
    };
    const events: RuntimeEvent<TestRequest>[] = [];
    const { transport } = createScriptedTransport([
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

    const { transport } = createScriptedTransport([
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

    const { transport } = createScriptedTransport(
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
    const { transport } = createScriptedTransport([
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

    // Wrap transport so that right before round 2 (after call_bg_script handed off to background),
    // the foreground moves from workspace-a to workspace-b.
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

    // Foreground turn already moved to workspace-b and ran call_fg_after_move there.
    const fgToolResult = runtime
      .history()
      .find((entry) => entry.role === "tool" && entry.toolCallId === "call_fg_after_move");
    expect(JSON.stringify(fgToolResult?.content ?? "")).toContain("workspace-b");

    // Wait for the detached background script to start its first step, then release it.
    await firstStepStarted;
    releaseBackgroundStep();

    // Wait for the detached background task to complete.
    const bgRecords = runtime.backgroundTaskRecords();
    expect(bgRecords.length).toBeGreaterThan(0);
    for (let i = 0; i < 100; i += 1) {
      const latest = runtime.backgroundTaskRecords().find((r) => r.toolCallId === "call_bg_script");
      if (latest && latest.status !== "running" && latest.status !== "starting") {
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }

    // Both calls made by the detached background script must have stayed on workspace-a,
    // while the foreground call ran on workspace-b.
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
