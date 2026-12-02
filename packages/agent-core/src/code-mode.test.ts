import { PassThrough } from "node:stream";
import assert from "node:assert/strict";
import { describe, test } from "vitest";

import { executeCodeMode } from "@spiritagent/code-mode";

import {
  buildBuiltinHostToolDefinitions,
  buildCodeModeToolDescriptors,
  buildDreamHostToolDefinitions,
  buildFinishTaskHostToolDefinitions,
  buildPlanModeHostToolDefinitions,
  buildTodoHostToolDefinitions,
  DEFAULT_CODE_MODE_RESERVED_ROOT_KEYS,
  createToolExecutionTextOutput,
  EXECUTE_TOOL_NAME,
  setLlmFetchTransportOverrideForTests,
  type BackgroundTaskCreateInput,
  type BackgroundTaskRecord,
  type BackgroundTaskStore,
  type JsonValue,
  type LlmTransport,
  type ToolExecutor,
} from "./index.js";
import { buildMcpCatalogSystemMessage, buildToolAgentMessages } from "./tool-agent.js";
import {
  HostToolExecutorProxy,
  type LocalHostToolService,
} from "./host-bridge/host-tool-executor.js";
import { JsonRpcPeer } from "./host-bridge/framing.js";
import { AgentRuntime } from "./runtime.js";
import { SessionTaskManager } from "./runtime/session-tasks.js";
import { LAZY_BUILT_IN_SERVER_DESKTOP } from "./tool-gateway/types.js";
import { FETCH_MCP_RESOURCE_TOOL_NAME } from "./tool-gateway/fetch-mcp-resource.js";
import { buildLspHostToolDefinitions } from "./lsp/tool-definitions.js";
import { APPLY_PATCH_HOST_TOOL_NAME } from "./open-responses/apply-patch-eligibility.js";

function toolNames(definitions: JsonValue): string[] {
  if (!Array.isArray(definitions)) return [];
  return definitions
    .map((entry) => {
      if (typeof entry !== "object" || entry === null || Array.isArray(entry)) return undefined;
      const fn = entry.function;
      if (typeof fn !== "object" || fn === null || Array.isArray(fn)) return undefined;
      return typeof fn.name === "string" ? fn.name : undefined;
    })
    .filter((name): name is string => Boolean(name));
}

function findDefinition(definitions: JsonValue, name: string): Record<string, unknown> | undefined {
  if (!Array.isArray(definitions)) return undefined;
  for (const entry of definitions) {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) continue;
    const fn = entry.function;
    if (typeof fn === "object" && fn !== null && !Array.isArray(fn) && fn.name === name) {
      return fn as Record<string, unknown>;
    }
  }
  return undefined;
}

function findDefinitionProperties(definitions: JsonValue, name: string): Record<string, unknown> {
  const def = findDefinition(definitions, name);
  assert.ok(def, `expected definition for ${name}`);
  const params = def.parameters as Record<string, unknown>;
  return params.properties as Record<string, unknown>;
}

function makeStubLocalService(): LocalHostToolService {
  return {
    toolDefinitionEnvironment: () => ({
      shellDisplayName: "bash",
      commandParameterDescription: "Command to execute.",
    }),
    parseCommand: async () => ({ name: "shell", command: "echo ok" }),
    requestFromFunctionCall: async (name, argumentsJson) => ({
      name,
      ...(JSON.parse(argumentsJson) as Record<string, JsonValue>),
    }),
    authorize: async (request) => {
      if (
        typeof request === "object" &&
        request !== null &&
        !Array.isArray(request) &&
        request.name === "create_file"
      ) {
        return {
          kind: "need-approval",
          approval: {
            kind: "create_file",
            path: String(request.path ?? "file.txt"),
            contentChars: String(request.content ?? "").length,
          },
        };
      }
      return { kind: "allowed" };
    },
    rememberApproval: async () => {},
    execute: async (request) => {
      if (typeof request === "object" && request !== null && !Array.isArray(request)) {
        if (request.name === "read_file") {
          return createToolExecutionTextOutput(
            JSON.stringify({ path: request.path, content: "hello" }),
          );
        }
        if (request.name === "create_file") {
          return createToolExecutionTextOutput(JSON.stringify({ created: request.path }));
        }
      }
      return createToolExecutionTextOutput("ok");
    },
  };
}

class MemoryBackgroundTaskStore implements BackgroundTaskStore {
  readonly records = new Map<string, BackgroundTaskRecord>();
  readonly outputs = new Map<string, string>();
  private seq = 1;

  async create(input: BackgroundTaskCreateInput): Promise<BackgroundTaskRecord> {
    const id = `task_${String(this.seq++).padStart(12, "0")}`;
    const now = Date.now();
    const record: BackgroundTaskRecord = {
      version: 1,
      id,
      ...input,
      owner: { id: "owner_test", pid: process.pid },
      status: "starting",
      background: false,
      outputPath: `/tmp/test-tasks/${input.kind}-${id}.log`,
      startedAtUnixMs: now,
      updatedAtUnixMs: now,
      elapsedMs: 0,
    };
    this.records.set(id, structuredClone(record));
    this.outputs.set(id, "");
    return structuredClone(record);
  }

  async save(record: BackgroundTaskRecord): Promise<void> {
    this.records.set(record.id, structuredClone(record));
  }

  async appendOutput(taskId: string, text: string): Promise<void> {
    this.outputs.set(taskId, (this.outputs.get(taskId) ?? "") + text);
  }

  async readOutputTail(taskId: string, maxChars: number): Promise<string> {
    return (this.outputs.get(taskId) ?? "").slice(-maxChars);
  }

  async list(): Promise<BackgroundTaskRecord[]> {
    return [...this.records.values()].map((record) => structuredClone(record));
  }
}

function makeStubPeer(): JsonRpcPeer {
  return new JsonRpcPeer(new PassThrough(), new PassThrough());
}

function makeStubTransport(
  startToolAgentRound: LlmTransport<
    Record<string, unknown>,
    { messages: JsonValue[]; steps: number }
  >["startToolAgentRound"],
): LlmTransport<Record<string, unknown>, { messages: JsonValue[]; steps: number }> {
  return {
    startToolAgentRound,
    compactHistoryManual: async (_config, _history) => {
      throw new Error("not implemented");
    },
    compactSummaryText: () => "",
    isContextOverflowError: () => false,
    llmHistoryAsApiMessages: (history) => history as unknown as JsonValue[],
    llmSystemPromptsForExport: () => [],
  };
}

describe("Pure Code Mode surface and runtime integration", () => {
  test("exposes single-entry execute tool with inline non-lazy TS signatures and lazy describe()", async () => {
    const peer = makeStubPeer();
    const proxy = new HostToolExecutorProxy(peer);
    proxy.setLocalHostService(makeStubLocalService());
    proxy.setBackgroundTaskExposure(true);
    proxy.setBuiltInLazyTools([
      {
        server: LAZY_BUILT_IN_SERVER_DESKTOP,
        toolName: "create_automation",
        description: "Create a scheduled automation.",
        inputSchema: {
          type: "object",
          required: ["name"],
          properties: { name: { type: "string" } },
        },
        excludeFromAskMode: true,
        agentModeExposure: "agent",
      },
    ]);
    proxy.setTransportConfigForToolDefinitions({
      transportKind: "open-responses",
      apiKey: "test",
      model: "openai/gpt-6.2-astra",
      sdk: "@ai-sdk/gateway",
      options: { applyPatch: true },
    });

    await proxy.refreshCaches();
    const cmDefs = proxy.toolDefinitionsJson();
    assert.deepEqual(toolNames(cmDefs), [EXECUTE_TOOL_NAME]);

    const execParams = findDefinitionProperties(cmDefs, EXECUTE_TOOL_NAME);
    assert.ok("code" in execParams);
    assert.ok("background" in execParams);

    const cmExecDesc = String(findDefinition(cmDefs, EXECUTE_TOOL_NAME)?.description ?? "");
    assert.match(cmExecDesc, /tools\.read_file/);
    assert.match(cmExecDesc, /tools\.apply_patch/);
    assert.doesNotMatch(cmExecDesc, /tools\.create_file/);
    assert.doesNotMatch(cmExecDesc, /tools\.edit_file/);
    assert.doesNotMatch(cmExecDesc, /tools\.delete_file/);
    assert.doesNotMatch(cmExecDesc, /desktop\.create_automation/);
    assert.doesNotMatch(cmExecDesc, /tool_describe/);

    const shellDesc = proxy.codeModeToolDescriptors().find((d) => d.canonicalName === "shell");
    const subagentDesc = proxy
      .codeModeToolDescriptors()
      .find((d) => d.canonicalName === "subagent");
    assert.ok(shellDesc && subagentDesc);
    assert.equal(
      "background" in ((shellDesc.inputSchema.properties ?? {}) as Record<string, unknown>),
      false,
    );
    assert.equal(
      "background" in ((subagentDesc.inputSchema.properties ?? {}) as Record<string, unknown>),
      false,
    );
  });

  test("places dynamic tool catalog at the end of system message with JS paths", () => {
    const catalog = {
      servers: [
        {
          name: "my-mcp",
          displayName: "My MCP",
          state: "ready" as const,
          tools: [{ name: "list-items", description: "List items" }],
          resources: [],
        },
      ],
      builtInServers: [
        {
          name: "desktop",
          displayName: "Desktop",
          tools: [{ name: "create_automation", description: "Create automation" }],
        },
      ],
      totalToolCount: 1,
      builtInToolCount: 1,
      totalResourceCount: 0,
      truncated: false,
      resourcesTruncated: false,
    };

    const cmCatalog = buildMcpCatalogSystemMessage(catalog) ?? "";
    assert.match(cmCatalog, /describe\(name\)/);
    assert.match(cmCatalog, /path="my_mcp\.list_items"/);
    assert.match(cmCatalog, /path="desktop\.create_automation"/);

    const messages = buildToolAgentMessages({
      historyMessages: [],
      mcpToolCatalog: catalog,
      model: "test-model",
      basicInfo: { workspaceRoot: "/workspace" },
    });
    const sysText = String((messages[0] as Record<string, unknown>).content ?? "");
    const basicIdx = sysText.indexOf("<basic_info>");
    const mcpIdx = sysText.indexOf("<mcp_catalog>");
    assert.ok(basicIdx > 0 && mcpIdx > basicIdx, "mcp_catalog should trail basic_info");
  });

  test("runs execute through AgentRuntime with inner approvals and unified execute background archive", async () => {
    const peer = makeStubPeer();
    const proxy = new HostToolExecutorProxy(peer);
    proxy.setLocalHostService(makeStubLocalService());
    proxy.setBackgroundTaskExposure(true);
    await proxy.refreshCaches();

    const taskStore = new MemoryBackgroundTaskStore();
    const taskManager = new SessionTaskManager({
      ownerSessionId: "ses_test",
      store: taskStore,
      onError: () => {},
    });

    let round = 0;
    const fakeTransport = makeStubTransport(async (_config, state) => {
      round += 1;
      if (round === 1) {
        return {
          kind: "success",
          result: {
            state: { ...state, steps: state.steps + 1 },
            step: {
              kind: "tool-calls",
              calls: [
                {
                  id: "call_exec_1",
                  name: EXECUTE_TOOL_NAME,
                  argumentsJson: JSON.stringify({
                    code: `
                        const a = await tools.read_file({ path: "a.ts" });
                        const b = await tools.create_file({ path: "b.ts", content: "export const x = 1;" });
                        console.log("done both");
                        return { read: a.content, created: b.created };
                      `,
                  }),
                },
              ],
            },
            requestTrace: [],
          },
        };
      }
      return {
        kind: "success",
        result: {
          state: {
            messages: [...state.messages, { role: "assistant", content: "All done." }],
            steps: state.steps + 1,
          },
          step: { kind: "final-response-ready" },
          requestTrace: [],
        },
      };
    });

    const innerLifecycle: string[] = [];
    const runtime = new AgentRuntime<
      Record<string, unknown>,
      { messages: JsonValue[]; steps: number },
      JsonValue
    >({
      config: { model: "test-model" },
      llmTransport: fakeTransport,
      toolExecutor: proxy as unknown as ToolExecutor<JsonValue>,
      onEvent: (event) => {
        if (event.kind === "tool-call-started" && event.parentToolCallId) {
          innerLifecycle.push(
            `started ${event.toolCallId} ${event.toolName} parent=${event.parentToolCallId}`,
          );
        }
        if (
          event.kind === "tool-execution-finished" &&
          event.execution.toolCallId.includes("#cm")
        ) {
          innerLifecycle.push(
            `finished ${event.execution.toolCallId} ${event.execution.toolName} failed=${event.execution.failed}`,
          );
        }
      },
      backgroundTasks: {
        manager: taskManager,
        scope: { runtimeId: "main" },
        persistHistory: async () => {},
      },
      createToolAgentState: (_history, userInput) => ({
        messages: [{ role: "user", content: userInput }],
        steps: 0,
      }),
      createContinuationState: () => ({ messages: [], steps: 0 }),
      appendToolResultMessage: (state, toolCallId, content) => ({
        messages: [...state.messages, { role: "tool", tool_call_id: toolCallId, content }],
        steps: state.steps,
      }),
      appendUserMessage: (state, content) => ({
        messages: [...state.messages, { role: "user", content }],
        steps: state.steps,
      }),
      extractAssistantText: (state) => {
        const last = state.messages.at(-1) as Record<string, unknown> | undefined;
        return typeof last?.content === "string" ? last.content : "";
      },
    });

    let sawInnerApproval = false;
    const turnPromise = runtime.submitUserTurn("Run code mode script");
    const pollInterval = setInterval(() => {
      const pending = runtime.currentPendingApproval();
      if (pending) {
        sawInnerApproval = true;
        assert.equal(pending.toolName, "create_file");
        assert.equal(pending.codeModeInner, true);
        void runtime.continuePendingApproval({ kind: "allow" }, pending.requestId);
      }
    }, 10);

    try {
      const result = await turnPromise;
      assert.equal(result.kind, "completed");
      assert.equal(result.assistantText, "All done.");
      assert.equal(sawInnerApproval, true);
      assert.equal(result.toolExecutions.length, 1);
      assert.equal(result.toolExecutions[0]?.toolName, EXECUTE_TOOL_NAME);
      assert.equal(result.toolExecutions[0]?.failed, false);
      assert.match(result.toolExecutions[0]?.output ?? "", /"created": "b\.ts"/);
      assert.deepEqual(innerLifecycle, [
        "started call_exec_1#cm1 read_file parent=call_exec_1",
        "finished call_exec_1#cm1 read_file failed=false",
        "started call_exec_1#cm2 create_file parent=call_exec_1",
        "finished call_exec_1#cm2 create_file failed=false",
      ]);

      const records = await taskStore.list();
      assert.equal(records.length, 1);
      assert.equal(records[0]?.kind, "execute");
      const archived = taskStore.outputs.get(records[0]!.id) ?? "";
      assert.match(archived, /done both/);
      assert.match(archived, /"created": "b\.ts"/);
    } finally {
      clearInterval(pollInterval);
    }
  });

  test("reports delay host UI for an inner delay call like a top-level one", async () => {
    const peer = makeStubPeer();
    const proxy = new HostToolExecutorProxy(peer);
    proxy.setLocalHostService(makeStubLocalService());
    proxy.setBackgroundTaskExposure(true);
    await proxy.refreshCaches();

    const taskManager = new SessionTaskManager({
      ownerSessionId: "ses_test",
      store: new MemoryBackgroundTaskStore(),
      onError: () => {},
    });

    let round = 0;
    const fakeTransport = makeStubTransport(async (_config, state) => {
      round += 1;
      if (round === 1) {
        return {
          kind: "success",
          result: {
            state: { ...state, steps: state.steps + 1 },
            step: {
              kind: "tool-calls",
              calls: [
                {
                  id: "call_exec_delay",
                  name: EXECUTE_TOOL_NAME,
                  argumentsJson: JSON.stringify({
                    code: `await tools.delay({ seconds: 0.05 }); return "waited";`,
                  }),
                },
              ],
            },
            requestTrace: [],
          },
        };
      }
      return {
        kind: "success",
        result: {
          state: {
            messages: [...state.messages, { role: "assistant", content: "Done." }],
            steps: state.steps + 1,
          },
          step: { kind: "final-response-ready" },
          requestTrace: [],
        },
      };
    });

    const delayStarts: Array<{
      toolCallId: string;
      startedAtUnixMs: number;
      deadlineUnixMs?: number;
    }> = [];
    let finishedDelay: { elapsedMs?: number; deadlineUnixMs?: number } | undefined;
    const runtime = new AgentRuntime<
      Record<string, unknown>,
      { messages: JsonValue[]; steps: number },
      JsonValue
    >({
      config: { model: "test-model" },
      llmTransport: fakeTransport,
      toolExecutor: proxy as unknown as ToolExecutor<JsonValue>,
      onEvent: (event) => {
        if (event.kind === "tool-execution-ui-updated" && event.hostUi.delay) {
          delayStarts.push({ toolCallId: event.toolCallId, ...event.hostUi.delay });
        }
        if (
          event.kind === "tool-execution-finished" &&
          event.execution.toolCallId === "call_exec_delay#cm1"
        ) {
          finishedDelay = event.execution.hostUi?.delay;
        }
      },
      backgroundTasks: {
        manager: taskManager,
        scope: { runtimeId: "main" },
        persistHistory: async () => {},
      },
      createToolAgentState: (_history, userInput) => ({
        messages: [{ role: "user", content: userInput }],
        steps: 0,
      }),
      createContinuationState: () => ({ messages: [], steps: 0 }),
      appendToolResultMessage: (state, toolCallId, content) => ({
        messages: [...state.messages, { role: "tool", tool_call_id: toolCallId, content }],
        steps: state.steps,
      }),
      appendUserMessage: (state, content) => ({
        messages: [...state.messages, { role: "user", content }],
        steps: state.steps,
      }),
      extractAssistantText: (state) => {
        const last = state.messages.at(-1) as Record<string, unknown> | undefined;
        return typeof last?.content === "string" ? last.content : "";
      },
    });

    const result = await runtime.submitUserTurn("Wait a moment");
    assert.equal(result.kind, "completed");

    assert.equal(delayStarts.length, 1);
    assert.equal(delayStarts[0]?.toolCallId, "call_exec_delay#cm1");
    assert.equal(delayStarts[0]!.deadlineUnixMs! - delayStarts[0]!.startedAtUnixMs, 50);
    assert.equal(finishedDelay?.deadlineUnixMs, delayStarts[0]?.deadlineUnixMs);
    assert.ok((finishedDelay?.elapsedMs ?? -1) >= 0);
  });

  test("disambiguates colliding MCP tool JS paths consistently across descriptors and catalog", () => {
    const descriptors = buildCodeModeToolDescriptors({
      nonLazyFunctionDefinitions: [],
      mcpToolIndex: [
        {
          server: "tracker",
          displayName: "Tracker",
          toolName: "list-issues",
          description: "List hyphenated issues",
          inputSchema: { type: "object", properties: {} },
        },
        {
          server: "tracker",
          displayName: "Tracker",
          toolName: "list_issues",
          description: "List underscored issues",
          inputSchema: { type: "object", properties: {} },
        },
        {
          server: "tracker",
          displayName: "Tracker",
          toolName: "delete",
          description: "Delete item",
          inputSchema: { type: "object", properties: {} },
        },
        {
          server: "tracker",
          displayName: "Tracker",
          toolName: "_delete",
          description: "Internal delete item",
          inputSchema: { type: "object", properties: {} },
        },
      ],
    });
    assert.deepEqual(
      descriptors.map((d) => ({ canonical: d.canonicalName, jsPath: d.jsPath })),
      [
        { canonical: "mcp:tracker/list-issues", jsPath: "tracker.list_issues" },
        { canonical: "mcp:tracker/list_issues", jsPath: "tracker.list_issues_2" },
        { canonical: "mcp:tracker/delete", jsPath: "tracker._delete" },
        { canonical: "mcp:tracker/_delete", jsPath: "tracker._delete_2" },
      ],
    );

    const catalog = buildMcpCatalogSystemMessage({
      servers: [
        {
          name: "tracker",
          displayName: "Tracker",
          state: "ready",
          tools: [
            { name: "list-issues", description: "List hyphenated issues" },
            { name: "list_issues", description: "List underscored issues" },
            { name: "delete", description: "Delete item" },
            { name: "_delete", description: "Internal delete item" },
          ],
          resources: [],
        },
      ],
      totalToolCount: 4,
      totalResourceCount: 0,
      truncated: false,
      resourcesTruncated: false,
    });
    assert.match(catalog ?? "", /path="tracker\.list_issues"/);
    assert.match(catalog ?? "", /path="tracker\.list_issues_2"/);
    assert.match(catalog ?? "", /path="tracker\._delete"/);
    assert.match(catalog ?? "", /path="tracker\._delete_2"/);

    // Dotted MCP tool names nest in both descriptors and catalog.
    const nested = buildCodeModeToolDescriptors({
      nonLazyFunctionDefinitions: [],
      mcpToolIndex: [
        {
          server: "browser",
          displayName: "Browser",
          toolName: "tabs.open",
          description: "Open a tab",
          inputSchema: { type: "object", properties: {} },
        },
      ],
    });
    assert.equal(nested[0]?.jsPath, "browser.tabs.open");
    assert.equal(nested[0]?.rawAlias, undefined);
    const nestedCatalog = buildMcpCatalogSystemMessage({
      servers: [
        {
          name: "browser",
          displayName: "Browser",
          state: "ready",
          tools: [{ name: "tabs.open", description: "Open a tab" }],
          resources: [],
        },
      ],
      totalToolCount: 1,
      totalResourceCount: 0,
      truncated: false,
      resourcesTruncated: false,
    });
    assert.match(nestedCatalog ?? "", /path="browser\.tabs\.open"/);

    // An MCP server whose name collides with a built-in root tool (e.g. `shell`) gets the same disambiguated namespace in both descriptors and catalog.
    const builtinCollidingDescriptors = buildCodeModeToolDescriptors({
      nonLazyFunctionDefinitions: [
        {
          type: "function",
          function: {
            name: "shell",
            description: "Built-in shell",
            parameters: { type: "object", properties: {} },
          },
        },
      ],
      mcpToolIndex: [
        {
          server: "shell",
          displayName: "Shell MCP",
          toolName: "run",
          description: "Remote shell MCP tool",
          inputSchema: { type: "object", properties: {} },
        },
      ],
    });
    assert.equal(
      builtinCollidingDescriptors.find((d) => d.canonicalName === "mcp:shell/run")?.jsPath,
      "shell_2.run",
    );
    const builtinCollidingCatalog = buildMcpCatalogSystemMessage({
      servers: [
        {
          name: "shell",
          displayName: "Shell MCP",
          state: "ready",
          tools: [{ name: "run", description: "Remote shell MCP tool" }],
          resources: [],
        },
      ],
      totalToolCount: 1,
      totalResourceCount: 0,
      truncated: false,
      resourcesTruncated: false,
    });
    assert.match(builtinCollidingCatalog ?? "", /path="shell_2\.run"/);
  });

  test("queues concurrent execute inner approvals without clobbering either sandbox", async () => {
    const peer = makeStubPeer();
    const proxy = new HostToolExecutorProxy(peer);
    proxy.setLocalHostService(makeStubLocalService());
    proxy.setBackgroundTaskExposure(true);
    await proxy.refreshCaches();

    const taskStore = new MemoryBackgroundTaskStore();
    const taskManager = new SessionTaskManager({
      ownerSessionId: "ses_concurrent",
      store: taskStore,
      onError: () => {},
    });

    let round = 0;
    const fakeTransport = makeStubTransport(async (_config, state) => {
      round += 1;
      if (round === 1) {
        return {
          kind: "success",
          result: {
            state: { ...state, steps: state.steps + 1 },
            step: {
              kind: "tool-calls",
              calls: [
                {
                  id: "call_exec_a",
                  name: EXECUTE_TOOL_NAME,
                  argumentsJson: JSON.stringify({
                    code: 'return await tools.create_file({ path: "first.ts", content: "1" });',
                  }),
                },
                {
                  id: "call_exec_b",
                  name: EXECUTE_TOOL_NAME,
                  argumentsJson: JSON.stringify({
                    code: 'return await tools.create_file({ path: "second.ts", content: "2" });',
                  }),
                },
              ],
            },
            requestTrace: [],
          },
        };
      }
      return {
        kind: "success",
        result: {
          state: {
            messages: [...state.messages, { role: "assistant", content: "Both approved." }],
            steps: state.steps + 1,
          },
          step: { kind: "final-response-ready" },
          requestTrace: [],
        },
      };
    });

    const runtime = new AgentRuntime<
      Record<string, unknown>,
      { messages: JsonValue[]; steps: number },
      JsonValue
    >({
      config: { model: "test-model" },
      llmTransport: fakeTransport,
      toolExecutor: proxy as unknown as ToolExecutor<JsonValue>,
      backgroundTasks: {
        manager: taskManager,
        scope: { runtimeId: "main" },
        persistHistory: async () => {},
      },
      createToolAgentState: (_history, userInput) => ({
        messages: [{ role: "user", content: userInput }],
        steps: 0,
      }),
      createContinuationState: () => ({ messages: [], steps: 0 }),
      appendToolResultMessage: (state, toolCallId, content) => ({
        messages: [...state.messages, { role: "tool", tool_call_id: toolCallId, content }],
        steps: state.steps,
      }),
      appendUserMessage: (state, content) => ({
        messages: [...state.messages, { role: "user", content }],
        steps: state.steps,
      }),
      extractAssistantText: (state) => {
        const last = state.messages.at(-1) as Record<string, unknown> | undefined;
        return typeof last?.content === "string" ? last.content : "";
      },
    });

    const approvedRequestIds = new Set<string>();
    const turnPromise = runtime.submitUserTurn("Run two concurrent execute scripts");
    const pollInterval = setInterval(() => {
      const pending = runtime.currentPendingApproval();
      if (pending?.requestId && !approvedRequestIds.has(pending.requestId)) {
        approvedRequestIds.add(pending.requestId);
        void runtime.continuePendingApproval({ kind: "allow" }, pending.requestId);
      }
    }, 10);

    try {
      const result = await turnPromise;
      assert.equal(result.kind, "completed");
      assert.equal(result.assistantText, "Both approved.");
      assert.equal(approvedRequestIds.size, 2);
      assert.equal(result.toolExecutions.length, 2);
      assert.equal(
        result.toolExecutions.every((ex) => !ex.failed),
        true,
      );
    } finally {
      clearInterval(pollInterval);
    }
  });

  test("abort settles paused execute approval when backgroundTasks is omitted", async () => {
    const peer = makeStubPeer();
    const proxy = new HostToolExecutorProxy(peer);
    proxy.setLocalHostService(makeStubLocalService());
    await proxy.refreshCaches();

    let round = 0;
    const fakeTransport = makeStubTransport(async (_config, state) => {
      round += 1;
      if (round === 1) {
        return {
          kind: "success",
          result: {
            state: { ...state, steps: state.steps + 1 },
            step: {
              kind: "tool-calls",
              calls: [
                {
                  id: "call_exec_abort",
                  name: EXECUTE_TOOL_NAME,
                  argumentsJson: JSON.stringify({
                    code: 'return await tools.create_file({ path: "abort.ts", content: "x" });',
                  }),
                },
              ],
            },
            requestTrace: [],
          },
        };
      }
      return {
        kind: "success",
        result: {
          state: {
            messages: [...state.messages, { role: "assistant", content: "Recovered after abort." }],
            steps: state.steps + 1,
          },
          step: { kind: "final-response-ready" },
          requestTrace: [],
        },
      };
    });

    const runtime = new AgentRuntime<
      Record<string, unknown>,
      { messages: JsonValue[]; steps: number },
      JsonValue
    >({
      config: { model: "test-model" },
      llmTransport: fakeTransport,
      toolExecutor: proxy as unknown as ToolExecutor<JsonValue>,
      createToolAgentState: (_history, userInput) => ({
        messages: [{ role: "user", content: userInput }],
        steps: 0,
      }),
      createContinuationState: () => ({ messages: [], steps: 0 }),
      appendToolResultMessage: (state, toolCallId, content) => ({
        messages: [...state.messages, { role: "tool", tool_call_id: toolCallId, content }],
        steps: state.steps,
      }),
      appendUserMessage: (state, content) => ({
        messages: [...state.messages, { role: "user", content }],
        steps: state.steps,
      }),
      extractAssistantText: (state) => {
        const last = state.messages.at(-1) as Record<string, unknown> | undefined;
        return typeof last?.content === "string" ? last.content : "";
      },
    });

    const turnPromise = runtime.submitUserTurn("Run and abort");
    await new Promise<void>((resolve, reject) => {
      const deadline = Date.now() + 5000;
      const timer = setInterval(() => {
        if (runtime.currentPendingApproval()) {
          clearInterval(timer);
          resolve();
        } else if (Date.now() > deadline) {
          clearInterval(timer);
          reject(new Error("Timed out waiting for inner approval"));
        }
      }, 10);
    });

    assert.equal(runtime.isBusy(), true);
    runtime.abort();
    assert.equal(runtime.currentPendingApproval(), undefined);
    const result = await turnPromise;
    assert.equal(result.kind, "completed");
    assert.equal(result.toolExecutions[0]?.failed, true);
    assert.match(result.toolExecutions[0]?.output ?? "", /aborted/i);
  });

  test("rejects direct top-level calls to sandbox-only tools with actionable execute guidance", async () => {
    const localHostService: LocalHostToolService = {
      ...makeStubLocalService(),
      requestFromFunctionCall: async (name) => {
        throw new Error(`localHostService must not be reached for top-level ${name}`);
      },
    };

    const proxy = new HostToolExecutorProxy(makeStubPeer());
    proxy.setLocalHostService(localHostService);
    proxy.setBuiltInLazyTools([
      {
        server: LAZY_BUILT_IN_SERVER_DESKTOP,
        toolName: "create_automation",
        description: "Create automation",
        inputSchema: { type: "object", properties: {} },
      },
    ]);
    await proxy.refreshCaches();

    // Even when arguments have mismatched types (e.g. "-C": "1" or "offset": "860"),
    // top-level calls are rejected with Code Mode guidance instead of schema-field errors.
    await assert.rejects(
      () => proxy.requestFromFunctionCall("grep", JSON.stringify({ pattern: "x", "-C": "1" })),
      /Tool "grep" is not a top-level tool\. Call it inside `execute` as `await tools\.grep\(\{ \.\.\. \}\)`.*Available top-level tools: execute/u,
    );
    await assert.rejects(
      () =>
        proxy.requestFromFunctionCall("read_file", JSON.stringify({ path: "a.ts", offset: "860" })),
      /Tool "read_file" is not a top-level tool\. Call it inside `execute` as `await tools\.read_file\(\{ \.\.\. \}\)`/u,
    );
    // Even valid arguments cannot bypass pure Code Mode at top level.
    await assert.rejects(
      () => proxy.requestFromFunctionCall("read_file", JSON.stringify({ path: "a.ts", offset: 1 })),
      /Tool "read_file" is not a top-level tool/u,
    );
    // Lazy tools also include a describe(...) hint.
    await assert.rejects(
      () => proxy.requestFromFunctionCall("create_automation", JSON.stringify({})),
      /await tools\.desktop\.create_automation\(\{ \.\.\. \}\)` \(call `describe\("desktop\.create_automation"\)` inside `execute` first/u,
    );
    // Truly unknown tools still receive standard unknown-tool error.
    await assert.rejects(
      () => proxy.requestFromFunctionCall("totally_unknown", JSON.stringify({})),
      /Unknown tool: totally_unknown\. Available tools: execute/u,
    );
  });

  test("preserves multi-tool execute outputs >32 KiB without outer re-truncation and spills archive when truncated", async () => {
    const archived: Array<{ toolCallId?: string; content: string }> = [];
    const seenToolMessages: string[] = [];

    const localService: LocalHostToolService = {
      ...makeStubLocalService(),
      execute: async (request) => {
        const record =
          typeof request === "object" && request !== null && !Array.isArray(request)
            ? (request as Record<string, unknown>)
            : {};
        const filePath = String(record.path ?? "");
        return createToolExecutionTextOutput(
          JSON.stringify({
            kind: "text",
            path: filePath,
            startLine: 1,
            endLine: 2,
            totalLines: 2,
            truncated: false,
            content: `header-${filePath}\n${"B".repeat(9_000)}`,
          }),
        );
      },
    };

    const proxy = new HostToolExecutorProxy(makeStubPeer());
    proxy.setLocalHostService(localService);
    await proxy.refreshCaches();

    let round = 0;
    const fakeTransport = makeStubTransport(async (_config, state) => {
      for (const message of state.messages) {
        if (typeof message === "object" && message !== null && !Array.isArray(message)) {
          const record = message as Record<string, unknown>;
          if (record.role === "tool") {
            const text =
              typeof record.content === "string"
                ? record.content
                : Array.isArray(record.content)
                  ? record.content
                      .map((part) =>
                        typeof part === "object" &&
                        part !== null &&
                        (part as Record<string, unknown>).type === "text" &&
                        typeof (part as Record<string, unknown>).text === "string"
                          ? ((part as Record<string, unknown>).text as string)
                          : "",
                      )
                      .join("")
                  : "";
            if (text && !seenToolMessages.includes(text)) {
              seenToolMessages.push(text);
            }
          }
        }
      }
      round += 1;
      if (round === 1) {
        // 5 inner calls => dynamic budget 64 KiB, returns ~45 KiB => must NOT be re-truncated to 32 KiB.
        return {
          kind: "success",
          result: {
            state: { ...state, steps: state.steps + 1 },
            step: {
              kind: "tool-calls",
              calls: [
                {
                  id: "call_exec_dynamic",
                  name: EXECUTE_TOOL_NAME,
                  argumentsJson: JSON.stringify({
                    code: `
                      const files = await Promise.all(["a", "b", "c", "d", "e"].map((p) => tools.read_file({ path: p })));
                      return {
                        a: files[0].content,
                        b: files[1].content,
                        c: files[2].content,
                        d: files[3].content,
                        e: files[4].content,
                      };
                    `,
                  }),
                },
              ],
            },
            requestTrace: [],
          },
        };
      }
      if (round === 2) {
        // 1 inner call => dynamic budget 32 KiB, returns ~54 KiB => MUST truncate key-aware + spill archive once.
        return {
          kind: "success",
          result: {
            state: { ...state, steps: state.steps + 1 },
            step: {
              kind: "tool-calls",
              calls: [
                {
                  id: "call_exec_spill",
                  name: EXECUTE_TOOL_NAME,
                  argumentsJson: JSON.stringify({
                    code: `
                      const f = await tools.read_file({ path: "big" });
                      return { small: "kept-intact", massive: f.content.repeat(6) };
                    `,
                  }),
                },
              ],
            },
            requestTrace: [],
          },
        };
      }
      return {
        kind: "success",
        result: {
          state: {
            messages: [...state.messages, { role: "assistant", content: "all done" }],
            steps: state.steps + 1,
          },
          step: { kind: "final-response-ready" },
          requestTrace: [],
        },
      };
    });

    const runtime = new AgentRuntime<
      Record<string, unknown>,
      { messages: JsonValue[]; steps: number },
      JsonValue
    >({
      config: { model: "test-model" },
      llmTransport: fakeTransport,
      toolExecutor: proxy as unknown as ToolExecutor<JsonValue>,
      persistToolOutputArchive: async (input) => {
        archived.push({
          ...(input.toolCallId !== undefined ? { toolCallId: input.toolCallId } : {}),
          content: input.content,
        });
        return `/archive/${input.toolCallId ?? "out"}.txt`;
      },
      createToolAgentState: (_history, userInput) => ({
        messages: [{ role: "user", content: userInput }],
        steps: 0,
      }),
      createContinuationState: (history) => ({
        messages: history as unknown as JsonValue[],
        steps: 0,
      }),
      appendToolResultMessage: (state, toolCallId, content) => ({
        messages: [...state.messages, { role: "tool", tool_call_id: toolCallId, content }],
        steps: state.steps,
      }),
      appendUserMessage: (state, content) => ({
        messages: [...state.messages, { role: "user", content }],
        steps: state.steps,
      }),
      extractAssistantText: (state) => {
        const last = state.messages.at(-1) as Record<string, unknown> | undefined;
        return typeof last?.content === "string" ? last.content : "";
      },
    });

    const result = await runtime.submitUserTurn("run");
    assert.equal(result.kind, "completed");
    assert.equal(result.assistantText, "all done");

    // First execute call (~45 KiB across 5 tools) survived intact without outer 32 KiB truncation.
    const firstMsg = seenToolMessages[0] ?? "";
    assert.ok(
      Buffer.byteLength(firstMsg, "utf8") > 40 * 1024,
      `expected >40KiB, got ${Buffer.byteLength(firstMsg, "utf8")} bytes: ${firstMsg.slice(0, 300)}`,
    );
    assert.ok(!firstMsg.includes("truncated"));
    assert.match(firstMsg, /=== a ===\nheader-a\n/u);
    assert.match(firstMsg, /=== e ===\nheader-e\n/u);

    // Second execute call (~54 KiB from 1 tool) truncated key-aware and archived ONCE.
    assert.equal(archived.length, 1);
    assert.equal(archived[0]?.toolCallId, "call_exec_spill");
    assert.ok(Buffer.byteLength(archived[0]!.content, "utf8") > 50 * 1024);
    const secondMsg = seenToolMessages[1] ?? "";
    assert.match(secondMsg, /=== small ===\nkept-intact/u);
    assert.match(secondMsg, /truncated \d+ bytes of "massive"/u);
    assert.match(secondMsg, /Full output archived at: \/archive\/call_exec_spill\.txt/u);
    assert.ok(!secondMsg.includes("[tool output truncated for context retry]"));
  });

  test("resolves tools.shell with non-zero exitCode structurally while rejecting thrown errors", async () => {
    const localService: LocalHostToolService = {
      ...makeStubLocalService(),
      authorize: async () => ({ kind: "allowed" }),
      execute: async (request) => {
        const record =
          typeof request === "object" && request !== null && !Array.isArray(request)
            ? (request as Record<string, unknown>)
            : {};
        if (record.name === "shell") {
          const command = String(record.command ?? "");
          if (command === "spawn-fail") {
            throw new Error("spawn EACCES");
          }
          return {
            ...createToolExecutionTextOutput(
              JSON.stringify({
                terminal: "bash",
                workspace: "/workspace",
                command,
                exitCode: 1,
                output: "test failed: 1 assertion",
              }),
            ),
            execution: { failed: true, exitCode: 1 },
          };
        }
        return createToolExecutionTextOutput("ok");
      },
    };

    const proxy = new HostToolExecutorProxy(makeStubPeer());
    proxy.setLocalHostService(localService);
    await proxy.refreshCaches();

    const execDesc = String(
      findDefinition(proxy.toolDefinitionsJson(), EXECUTE_TOOL_NAME)?.description ?? "",
    );
    assert.match(execDesc, /Failed tool calls reject with an `Error`/u);
    assert.match(execDesc, /tools\.shell` resolves with `\{ exitCode, output, \.\.\. \}`/u);
    assert.doesNotMatch(execDesc, /tools\.ls\([\s\S]*?error\?: string/u);

    let round = 0;
    const fakeTransport = makeStubTransport(async (_config, state) => {
      round += 1;
      if (round === 1) {
        return {
          kind: "success",
          result: {
            state: { ...state, steps: state.steps + 1 },
            step: {
              kind: "tool-calls",
              calls: [
                {
                  id: "call_shell_nonzero",
                  name: EXECUTE_TOOL_NAME,
                  argumentsJson: JSON.stringify({
                    code: `
                      const res = await tools.shell({ command: "pnpm test", reason: "Run tests" });
                      let spawnErr = null;
                      try {
                        await tools.shell({ command: "spawn-fail", reason: "Trigger spawn error" });
                      } catch (err) {
                        spawnErr = String(err.message || err);
                      }
                      return { exitCode: res.exitCode, output: res.output, spawnErr };
                    `,
                  }),
                },
              ],
            },
            requestTrace: [],
          },
        };
      }
      return {
        kind: "success",
        result: {
          state: {
            messages: [...state.messages, { role: "assistant", content: "checked" }],
            steps: state.steps + 1,
          },
          step: { kind: "final-response-ready" },
          requestTrace: [],
        },
      };
    });

    const runtime = new AgentRuntime<
      Record<string, unknown>,
      { messages: JsonValue[]; steps: number },
      JsonValue
    >({
      config: { model: "test-model" },
      llmTransport: fakeTransport,
      toolExecutor: proxy as unknown as ToolExecutor<JsonValue>,
      createToolAgentState: (_history, userInput) => ({
        messages: [{ role: "user", content: userInput }],
        steps: 0,
      }),
      createContinuationState: (history) => ({
        messages: history as unknown as JsonValue[],
        steps: 0,
      }),
      appendToolResultMessage: (state, toolCallId, content) => ({
        messages: [...state.messages, { role: "tool", tool_call_id: toolCallId, content }],
        steps: state.steps,
      }),
      appendUserMessage: (state, content) => ({
        messages: [...state.messages, { role: "user", content }],
        steps: state.steps,
      }),
      extractAssistantText: (state) => {
        const last = state.messages.at(-1) as Record<string, unknown> | undefined;
        return typeof last?.content === "string" ? last.content : "";
      },
    });

    const result = await runtime.submitUserTurn("check shell");
    assert.equal(result.kind, "completed");
    assert.equal(result.toolExecutions[0]?.failed, false);
    assert.deepEqual(JSON.parse(result.toolExecutions[0]?.output ?? "{}"), {
      exitCode: 1,
      output: "test failed: 1 assertion",
      spawnErr: "spawn EACCES",
    });
  });

  test("apply_patch is exposed in the sandbox only when options.applyPatch is enabled and executes inner calls", async () => {
    const executedRequests: JsonValue[] = [];
    const localService: LocalHostToolService = {
      ...makeStubLocalService(),
      requestFromFunctionCall: async (name, argumentsJson) => {
        const parsed = JSON.parse(argumentsJson) as Record<string, JsonValue>;
        return { name, ...parsed };
      },
      execute: async (request) => {
        executedRequests.push(request);
        const rec = request as { operation?: { path?: string; type?: string } };
        return createToolExecutionTextOutput(
          JSON.stringify({
            action: "apply_patch",
            operation: rec.operation?.type ?? "update_file",
            path: rec.operation?.path ?? "demo.txt",
            oldChars: 10,
            newChars: 12,
          }),
        );
      },
    };

    const proxy = new HostToolExecutorProxy(makeStubPeer());
    proxy.setLocalHostService(localService);
    proxy.setTransportConfigForToolDefinitions({
      transportKind: "open-responses",
      apiKey: "test",
      model: "gpt-5.4",
      sdk: "@ai-sdk/openai",
    });
    await proxy.refreshCaches();

    // Without options.applyPatch, sandbox exposes create/edit/delete and omits apply_patch.
    const namesWithout = proxy.codeModeToolDescriptors().map((d) => d.canonicalName);
    assert.equal(namesWithout.includes("apply_patch"), false);
    assert.equal(namesWithout.includes("edit_file"), true);

    // With options.applyPatch, sandbox exposes apply_patch and hides create/edit/delete.
    proxy.setTransportConfigForToolDefinitions({
      transportKind: "open-responses",
      apiKey: "test",
      model: "gpt-5.4",
      sdk: "@ai-sdk/openai",
      options: { applyPatch: true },
    });
    const namesWith = proxy.codeModeToolDescriptors().map((d) => d.canonicalName);
    assert.equal(namesWith.includes("apply_patch"), true);
    assert.equal(namesWith.includes("edit_file"), false);
    assert.equal(namesWith.includes("create_file"), false);
    assert.equal(namesWith.includes("delete_file"), false);
    assert.deepEqual(toolNames(proxy.toolDefinitionsJson()), [EXECUTE_TOOL_NAME]);

    // Ask mode hides apply_patch even when options.applyPatch is set.
    proxy.setAgentModeToolExposure("ask");
    assert.equal(
      proxy.codeModeToolDescriptors().some((d) => d.canonicalName === "apply_patch"),
      false,
    );
    proxy.setAgentModeToolExposure("agent");

    // Execute an inner tools.apply_patch(...) call through the QuickJS sandbox.
    const sandboxResult = await executeCodeMode({
      code: `
        const out = await tools.apply_patch({
          operation: { type: "update_file", path: "demo.txt", diff: "@@\\n-old\\n+new" },
        });
        return out;
      `,
      tools: proxy.codeModeToolDescriptors(),
      invokeTool: async (call) => {
        const req = await proxy.requestFromCodeModeInnerCall(
          call.canonicalName,
          JSON.stringify(call.args ?? {}),
        );
        const decision = await proxy.authorize(req);
        assert.equal(decision.kind, "allowed");
        const output = await proxy.execute(req);
        return { ok: true, value: JSON.parse(output.summaryText) };
      },
    });

    assert.equal(sandboxResult.ok, true);
    assert.equal(executedRequests.length, 1);
    assert.deepEqual(executedRequests[0], {
      name: "apply_patch",
      operation: { type: "update_file", path: "demo.txt", diff: "@@\n-old\n+new" },
    });
    assert.deepEqual(sandboxResult.value, {
      action: "apply_patch",
      operation: "update_file",
      path: "demo.txt",
      oldChars: 10,
      newChars: 12,
    });
  });

  test("host-executed provider tools run inside the sandbox with structured output and hostUi.providerTool", async () => {
    const proxy = new HostToolExecutorProxy(makeStubPeer());
    proxy.setLocalHostService(makeStubLocalService());
    proxy.setTransportConfigForToolDefinitions({
      transportKind: "openai-compatible",
      apiKey: "test-key",
      baseUrl: "https://provider.test/v1",
      model: "demo-model",
      providerTools: [
        {
          label: "Web Search",
          ui: { expand: false },
          tools: [
            {
              type: "function",
              function: {
                name: "web_search",
                description: "Search the web.",
                parameters: {
                  type: "object",
                  required: ["query"],
                  properties: { query: { type: "string" } },
                  additionalProperties: false,
                },
              },
            },
          ],
          execute: {
            path: "/search",
            body: { text_query: "{arg.query}" },
            resultsPath: "search_results",
            fields: { title: "title", url: "url", snippet: "snippet" },
          },
        },
      ],
    });
    await proxy.refreshCaches();

    // Top-level stays execute only; web_search is a non-lazy descriptor with outputSchema and reserved root key.
    assert.deepEqual(toolNames(proxy.toolDefinitionsJson()), [EXECUTE_TOOL_NAME]);
    const webSearchDescriptor = proxy
      .codeModeToolDescriptors()
      .find((d) => d.canonicalName === "web_search");
    assert.ok(webSearchDescriptor);
    assert.equal(webSearchDescriptor.lazy, false);
    assert.ok(webSearchDescriptor.outputSchema);
    assert.ok(proxy.mcpToolCatalogSnapshot().reservedRootKeys?.includes("web_search"));

    setLlmFetchTransportOverrideForTests(async () => {
      return new Response(
        JSON.stringify({
          search_results: [{ title: "Spirit", url: "https://spirit.dev", snippet: "Agent" }],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });

    try {
      const request = await proxy.requestFromCodeModeInnerCall(
        "web_search",
        JSON.stringify({ query: "Spirit" }),
      );
      assert.deepEqual(await proxy.authorize(request), { kind: "allowed" });
      assert.equal(await proxy.describeApproval(request), undefined);

      const output = await proxy.execute(request);
      assert.equal(output.execution?.failed, undefined);
      assert.deepEqual(JSON.parse(output.summaryText), {
        results: [{ title: "Spirit", url: "https://spirit.dev", snippet: "Agent" }],
      });
      assert.deepEqual(output.hostUi?.providerTool, {
        label: "Web Search",
        suppressExpand: true,
      });

      // Invalid arguments fail fast with hostUi preserved.
      const invalidReq = await proxy.requestFromCodeModeInnerCall("web_search", JSON.stringify({}));
      const invalidOut = await proxy.execute(invalidReq);
      assert.equal(invalidOut.execution?.failed, true);
      assert.match(invalidOut.summaryText, /missing required argument "query"/);
      assert.deepEqual(invalidOut.hostUi?.providerTool, {
        label: "Web Search",
        suppressExpand: true,
      });
    } finally {
      setLlmFetchTransportOverrideForTests(undefined);
    }

    // Opting out of providerTools removes web_search from the sandbox.
    proxy.setTransportConfigForToolDefinitions({
      transportKind: "openai-compatible",
      apiKey: "test-key",
      baseUrl: "https://provider.test/v1",
      model: "demo-model",
      providerToolsEnabled: false,
      providerTools: [
        {
          label: "Web Search",
          tools: [
            {
              type: "function",
              function: {
                name: "web_search",
                description: "Search the web.",
                parameters: { type: "object", properties: { query: { type: "string" } } },
              },
            },
          ],
          execute: { path: "/search" },
        },
      ],
    });
    assert.equal(
      proxy.codeModeToolDescriptors().some((d) => d.canonicalName === "web_search"),
      false,
    );
  });

  test("dream-only tool surface exposes execute with dream-only descriptors and rejects direct dream_* calls", async () => {
    const proxy = new HostToolExecutorProxy(makeStubPeer());
    proxy.setLocalHostService(makeStubLocalService());
    proxy.setBuiltInLazyTools([
      {
        server: LAZY_BUILT_IN_SERVER_DESKTOP,
        toolName: "create_automation",
        description: "Create automation.",
        inputSchema: { type: "object", properties: {} },
      },
    ]);
    proxy.setDreamToolDefinitions(buildDreamHostToolDefinitions());
    proxy.setDreamOnlyToolSurface(true);
    await proxy.refreshCaches();

    assert.deepEqual(toolNames(proxy.toolDefinitionsJson()), [EXECUTE_TOOL_NAME]);
    assert.deepEqual(
      proxy
        .codeModeToolDescriptors()
        .map((d) => d.canonicalName)
        .sort(),
      ["dream_delete", "dream_list", "dream_read", "dream_record", "dream_update"],
    );
    assert.equal(
      proxy.codeModeToolDescriptors().some((d) => d.lazy),
      false,
    );

    await assert.rejects(
      () => proxy.requestFromFunctionCall("dream_list", "{}"),
      /Call it inside `execute` as `await tools\.dream_list/,
    );
    const innerReq = await proxy.requestFromCodeModeInnerCall("dream_list", "{}");
    assert.deepEqual(innerReq, { name: "dream_list" });
  });

  test("default reserved root keys match the built-in sandbox tool names", () => {
    const builtInNames = new Set([
      ...toolNames(
        buildBuiltinHostToolDefinitions({
          shellDisplayName: "bash",
          commandParameterDescription: "Command to execute.",
          backgroundTasksEnabled: true,
          subagentEnabled: true,
        }),
      ),
      ...toolNames(buildFinishTaskHostToolDefinitions()),
      ...toolNames(buildTodoHostToolDefinitions()),
      ...toolNames(buildPlanModeHostToolDefinitions()),
      ...toolNames(buildDreamHostToolDefinitions()),
      ...toolNames(buildLspHostToolDefinitions()),
      APPLY_PATCH_HOST_TOOL_NAME,
      FETCH_MCP_RESOURCE_TOOL_NAME,
    ]);
    assert.deepEqual([...DEFAULT_CODE_MODE_RESERVED_ROOT_KEYS].sort(), [...builtInNames].sort());
  });
});
