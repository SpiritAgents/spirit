import assert from "node:assert/strict";
import { describe, test } from "vitest";

import {
  createToolExecutionTextOutput,
  EXECUTE_TOOL_NAME,
  shouldUseApplyPatchFileTools,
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

describe("Code Mode surface and runtime integration", () => {
  test("exposes exact three-mode tool surfaces and suppresses apply_patch in pure code-mode", async () => {
    const peer = new JsonRpcPeer(() => {});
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

    // 1. function-calling mode
    proxy.setCodeMode("function-calling");
    await proxy.refreshCaches();
    const fcDefs = proxy.toolDefinitionsJson();
    const fcNames = toolNames(fcDefs);
    assert.ok(!fcNames.includes(EXECUTE_TOOL_NAME));
    assert.ok(fcNames.includes("tool_describe"));
    assert.ok(fcNames.includes("tool_call"));
    assert.ok(fcNames.includes("shell"));
    assert.ok(!fcNames.includes("edit_file")); // replaced by apply_patch on GPT-6.2
    const fcShellParams = findDefinitionProperties(fcDefs, "shell");
    assert.ok("background" in fcShellParams);

    // 2. hybrid mode
    proxy.setCodeMode("hybrid");
    await proxy.refreshCaches();
    const hybridDefs = proxy.toolDefinitionsJson();
    const hybridNames = toolNames(hybridDefs);
    assert.ok(hybridNames.includes(EXECUTE_TOOL_NAME));
    assert.ok(hybridNames.includes("shell"));
    assert.ok(!hybridNames.includes("tool_describe"));
    assert.ok(!hybridNames.includes("tool_call"));
    const hybridShellParams = findDefinitionProperties(hybridDefs, "shell");
    assert.ok(!("background" in hybridShellParams));
    const hybridExecParams = findDefinitionProperties(hybridDefs, EXECUTE_TOOL_NAME);
    assert.ok("background" in hybridExecParams);
    const hybridExecDesc = String(findDefinition(hybridDefs, EXECUTE_TOOL_NAME)?.description ?? "");
    assert.match(hybridExecDesc, /tools\.read_file/);
    assert.doesNotMatch(hybridExecDesc, /desktop\.create_automation/);

    // 3. pure code-mode
    proxy.setCodeMode("code-mode");
    await proxy.refreshCaches();
    const cmDefs = proxy.toolDefinitionsJson();
    const cmNames = toolNames(cmDefs);
    assert.deepEqual(cmNames, [EXECUTE_TOOL_NAME]);
    assert.equal(
      shouldUseApplyPatchFileTools(
        {
          transportKind: "open-responses",
          model: "openai/gpt-6.2-astra",
          sdk: "@ai-sdk/gateway",
          options: { applyPatch: true },
          codeMode: "code-mode",
        },
        { agentMode: "agent" },
      ),
      false,
    );
    const cmExecDesc = String(findDefinition(cmDefs, EXECUTE_TOOL_NAME)?.description ?? "");
    assert.match(cmExecDesc, /tools\.create_file/);
    assert.match(cmExecDesc, /tools\.edit_file/);
    assert.match(cmExecDesc, /tools\.delete_file/);
  });

  test("places dynamic tool catalog at the end of system message with JS paths in Code Mode", () => {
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

    const cmCatalog = buildMcpCatalogSystemMessage(catalog, { codeMode: "code-mode" }) ?? "";
    assert.match(cmCatalog, /describe\(name\)/);
    assert.match(cmCatalog, /path="my_mcp\.list_items"/);
    assert.match(cmCatalog, /path="desktop\.create_automation"/);

    const messages = buildToolAgentMessages({
      historyMessages: [],
      mcpToolCatalog: catalog,
      model: "test-model",
      basicInfo: { workspaceRoot: "/workspace" },
      codeMode: "code-mode",
    });
    const sysText = String((messages[0] as Record<string, unknown>).content ?? "");
    const basicIdx = sysText.indexOf("<basic_info>");
    const mcpIdx = sysText.indexOf("<mcp_catalog>");
    assert.ok(
      basicIdx > 0 && mcpIdx > basicIdx,
      "mcp_catalog should trail basic_info in Code Mode",
    );
  });

  test("runs execute through AgentRuntime with inner approvals and unified execute background archive", async () => {
    const peer = new JsonRpcPeer(() => {});
    const proxy = new HostToolExecutorProxy(peer);
    proxy.setLocalHostService(makeStubLocalService());
    proxy.setBackgroundTaskExposure(true);
    proxy.setCodeMode("code-mode");
    await proxy.refreshCaches();

    const taskStore = new MemoryBackgroundTaskStore();
    const taskManager = new SessionTaskManager({
      ownerSessionId: "ses_test",
      store: taskStore,
      onError: () => {},
    });

    let round = 0;
    const fakeTransport: LlmTransport<
      Record<string, unknown>,
      { messages: JsonValue[]; steps: number }
    > = {
      startToolAgentRound: async (_config, state) => {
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
      },
    };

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

    // Auto-approve the inner `create_file` approval triggered from inside the QuickJS sandbox!
    let sawInnerApproval = false;
    const turnPromise = runtime.submitUserTurn("Run code mode script");
    const pollInterval = setInterval(() => {
      const pending = runtime.currentPendingApproval();
      if (pending) {
        sawInnerApproval = true;
        assert.equal(pending.toolName, "create_file");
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

      // Verify unified execute task record & full output archiving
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
});
