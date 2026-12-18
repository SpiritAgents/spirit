import { PassThrough } from "node:stream";
import assert from "node:assert/strict";
import { describe, test, vi } from "vitest";

import { executeCodeMode } from "@spiritagent/code-mode";

import {
  buildBuiltinHostToolDefinitions,
  buildCodeModeToolDescriptors,
  buildDreamHostToolDefinitions,
  buildTodoHostToolDefinitions,
  DEFAULT_CODE_MODE_RESERVED_ROOT_KEYS,
  createToolExecutionTextOutput,
  EXECUTE_TOOL_NAME,
  SET_THREAD_TITLE_TOOL,
  type JsonValue,
  type ToolCallRequest,
} from "./index.js";
import { MemoryBackgroundTaskStore } from "./test-support/memory-background-task-store.js";
import {
  appendScriptedToolResult,
  appendScriptedUserMessage,
  createScriptedState,
  extractScriptedAssistantText,
  finalResponse,
  historyAsPlainApiMessages,
  toolCalls,
  type ScriptedState,
} from "./test-support/scripted-runtime-harness.js";
import type { AgentRuntimeOptions } from "./runtime/types.js";
import { buildMcpCatalogSystemMessage } from "./tool-agent.js";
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
import { APPLY_PATCH_HOST_TOOL_NAME } from "./apply-patch-eligibility.js";

import type { ToolDefinition } from "./tool-definition.js";

function toolNames(definitions: readonly ToolDefinition[]): string[] {
  return definitions.map((entry) => entry.name).filter((name) => name.length > 0);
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

function makeStubPeer(): JsonRpcPeer {
  return new JsonRpcPeer(new PassThrough(), new PassThrough());
}

function executeCall(id: string, code: string): ToolCallRequest {
  return { id, name: EXECUTE_TOOL_NAME, argumentsJson: JSON.stringify({ code }) };
}

function codeModeOptions(
  proxy: HostToolExecutorProxy,
  ...rounds: ToolCallRequest[][]
): AgentRuntimeOptions<undefined, ScriptedState, JsonValue> {
  return {
    config: undefined,
    llmTransport: {
      async startToolAgentRound(_config, state) {
        const calls = rounds.shift();
        return calls ? toolCalls(state, calls) : finalResponse(state, "done");
      },
      async compactHistoryManual() {
        throw new Error("Unexpected compaction");
      },
    },
    toolExecutor: proxy,
    createToolAgentState: createScriptedState,
    createContinuationState: (history) => ({
      messages: historyAsPlainApiMessages(history),
      steps: 0,
    }),
    appendToolResultMessage: appendScriptedToolResult,
    appendUserMessage: appendScriptedUserMessage,
    extractAssistantText: extractScriptedAssistantText,
  };
}

async function managedRuntime(...calls: ToolCallRequest[]) {
  const proxy = new HostToolExecutorProxy(makeStubPeer());
  proxy.setLocalHostService(makeStubLocalService());
  proxy.setBackgroundTaskExposure(true);
  await proxy.refreshCaches();
  const store = new MemoryBackgroundTaskStore();
  const manager = new SessionTaskManager({ ownerSessionId: "test", store, onError: () => {} });
  const runtime = new AgentRuntime({
    ...codeModeOptions(proxy, calls),
    backgroundTasks: { manager, scope: { runtimeId: "main" }, persistHistory: async () => {} },
  });
  return { runtime, store };
}

async function waitForApproval(runtime: AgentRuntime<undefined, ScriptedState, JsonValue>) {
  return vi.waitFor(
    () => {
      const approval = runtime.currentPendingApproval();
      assert.ok(approval?.requestId);
      return approval;
    },
    { interval: 5, timeout: 3000 },
  );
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
      },
    ]);
    proxy.setModelProfile({
      name: "demo-apply-patch-model",
      capabilities: ["languageModel"],
      applyPatch: true,
      source: "catalog",
    });

    await proxy.refreshCaches();
    const cmDefs = proxy.toolDefinitionsJson();
    assert.deepEqual(toolNames(cmDefs), [EXECUTE_TOOL_NAME]);

    const execParams = cmDefs[0]!.inputSchema.properties as Record<string, unknown>;
    assert.ok("code" in execParams);
    assert.ok("background" in execParams);

    const cmExecDesc = cmDefs[0]!.description;
    assert.match(cmExecDesc, /tools\.read_file/);
    assert.match(cmExecDesc, /tools\.apply_patch/);
    assert.doesNotMatch(cmExecDesc, /desktop\.create_automation/);

    const lazyTool = proxy
      .codeModeToolDescriptors()
      .find((tool) => tool.jsPath === "desktop.create_automation");
    assert.equal(lazyTool?.lazy, true);
  });

  test("an inner approval keeps each call paired with its parent and archives a single task", async ({
    onTestFinished,
  }) => {
    const { runtime, store } = await managedRuntime(
      executeCall(
        "batch",
        `
      const a = await tools.read_file({ path: "a.ts" });
      const b = await tools.create_file({ path: "b.ts", content: "export const x = 1;" });
      console.log("done both");
      return { read: a.content, created: b.created };
    `,
      ),
    );
    onTestFinished(() => runtime.shutdown());
    const turn = runtime.submitUserTurn("run");
    const pending = await waitForApproval(runtime);
    assert.equal(pending.toolName, "create_file");
    assert.equal(pending.codeModeInner, true);
    await runtime.continuePendingApproval({ kind: "allow" }, pending.requestId);

    const result = await turn;
    assert.equal(result.kind, "completed");
    assert.equal(result.toolExecutions.length, 1);
    assert.equal(result.toolExecutions[0]?.toolName, EXECUTE_TOOL_NAME);
    assert.equal(result.toolExecutions[0]?.failed, false);
    assert.match(result.toolExecutions[0]?.output ?? "", /"created": "b\.ts"/);
    const events = runtime.drainEvents();
    const starts = events
      .filter((event) => event.kind === "tool-call-started")
      .filter((event) => event.parentToolCallId === "batch");
    assert.deepEqual(
      starts.map((event) => event.toolName),
      ["read_file", "create_file"],
    );
    const finished = events.filter((event) => event.kind === "tool-execution-finished");
    for (const start of starts) {
      const end = finished.find((event) => event.execution.toolCallId === start.toolCallId);
      assert.ok(end && events.indexOf(end) > events.indexOf(start));
      assert.equal(end.execution.toolName, start.toolName);
      assert.equal(end.execution.failed, false);
    }

    const records = await store.list();
    assert.equal(records.length, 1);
    assert.equal(records[0]?.kind, "execute");
    const archived = store.outputs.get(records[0]!.id) ?? "";
    assert.match(archived, /done both/);
    assert.match(archived, /"created": "b\.ts"/);
  });

  test("Code Mode delay reports the same deadline at start and completion", async ({
    onTestFinished,
  }) => {
    const { runtime } = await managedRuntime(
      executeCall("wait", 'await tools.delay({ seconds: 0.05 }); return "waited";'),
    );
    onTestFinished(() => runtime.shutdown());
    assert.equal((await runtime.submitUserTurn("wait")).kind, "completed");
    const events = runtime.drainEvents();
    const start = events.find(
      (event) => event.kind === "tool-execution-ui-updated" && event.hostUi.delay,
    );
    assert.equal(start?.kind, "tool-execution-ui-updated");
    const delay = start.hostUi.delay;
    assert.ok(delay?.deadlineUnixMs);
    assert.equal(delay.deadlineUnixMs - delay.startedAtUnixMs, 50);
    const end = events.find(
      (event) =>
        event.kind === "tool-execution-finished" && event.execution.toolCallId === start.toolCallId,
    );
    assert.equal(end?.kind, "tool-execution-finished");
    assert.equal(end.execution.toolName, "delay");
    assert.equal(end.execution.hostUi?.delay?.deadlineUnixMs, delay.deadlineUnixMs);
    assert.ok((end.execution.hostUi?.delay?.elapsedMs ?? -1) >= 0);
  });

  test("the catalog advertises the callable JavaScript paths for colliding and nested MCP names", () => {
    const servers = [
      { name: "tracker", names: ["list-issues", "list_issues", "delete", "_delete"] },
      { name: "my-browser", names: ["tabs.open"] },
      { name: "shell", names: ["run"] },
    ].map(({ name, names }) => ({
      name,
      displayName: name,
      state: "ready" as const,
      tools: names.map((tool) => ({ name: tool, description: tool })),
      resources: [],
    }));
    const inputSchema = { type: "object", properties: {} };
    const mcpToolIndex = servers.flatMap((server) =>
      server.tools.map((tool) => ({
        server: server.name,
        displayName: server.displayName,
        toolName: tool.name,
        description: tool.description,
        inputSchema,
      })),
    );
    const descriptors = buildCodeModeToolDescriptors({
      nonLazyFunctionDefinitions: [{ name: "shell", description: "Built-in shell", inputSchema }],
      mcpToolIndex,
    }).filter((tool) => tool.lazy);
    assert.deepEqual(
      Object.fromEntries(descriptors.map((tool) => [tool.canonicalName, tool.jsPath])),
      {
        "mcp:tracker/list-issues": "tracker.list_issues",
        "mcp:tracker/list_issues": "tracker.list_issues_2",
        "mcp:tracker/delete": "tracker._delete",
        "mcp:tracker/_delete": "tracker._delete_2",
        "mcp:my-browser/tabs.open": "my_browser.tabs.open",
        "mcp:shell/run": "shell_2.run",
      },
    );
    const catalog = buildMcpCatalogSystemMessage({
      servers,
      builtInServers: [
        {
          name: "desktop",
          displayName: "Desktop",
          tools: [{ name: "create_automation", description: "Create automation" }],
        },
      ],
      totalToolCount: mcpToolIndex.length,
      builtInToolCount: 1,
      totalResourceCount: 0,
    });
    assert.ok(catalog);
    for (const tool of descriptors)
      assert.ok(catalog.includes(`path="${tool.jsPath}"`), tool.jsPath);
    assert.ok(catalog.includes('path="desktop.create_automation"'));
  });

  test("concurrent scripts require separate approvals and keep their own results", async ({
    onTestFinished,
  }) => {
    const { runtime } = await managedRuntime(
      executeCall("first", 'return await tools.create_file({ path: "first.ts", content: "1" });'),
      executeCall("second", 'return await tools.create_file({ path: "second.ts", content: "2" });'),
    );
    onTestFinished(() => runtime.shutdown());
    const turn = runtime.submitUserTurn("run both");
    const first = await waitForApproval(runtime);
    await runtime.continuePendingApproval({ kind: "allow" }, first.requestId);
    const second = await waitForApproval(runtime);
    assert.notEqual(second.requestId, first.requestId);
    await runtime.continuePendingApproval({ kind: "allow" }, second.requestId);
    const result = await turn;
    assert.equal(result.kind, "completed");
    assert.deepEqual(
      result.toolExecutions.map((entry) => [entry.toolCallId, JSON.parse(entry.output).created]),
      [
        ["first", "first.ts"],
        ["second", "second.ts"],
      ],
    );
  });

  test("abort settles a paused approval without a background task manager", async () => {
    const proxy = new HostToolExecutorProxy(makeStubPeer());
    proxy.setLocalHostService(makeStubLocalService());
    await proxy.refreshCaches();
    const runtime = new AgentRuntime(
      codeModeOptions(proxy, [
        executeCall("abort", 'return await tools.create_file({ path: "abort.ts", content: "x" });'),
      ]),
    );
    const turn = runtime.submitUserTurn("run and abort");
    await waitForApproval(runtime);
    runtime.abort();
    assert.equal(runtime.currentPendingApproval(), undefined);
    const result = await turn;
    assert.equal(result.kind, "completed");
    assert.equal(result.toolExecutions[0]?.failed, true);
    assert.match(result.toolExecutions[0]?.output ?? "", /aborted/i);
  });

  test("rejects direct calls to Code Mode tools with actionable execute guidance", async () => {
    const localHostService: LocalHostToolService = {
      ...makeStubLocalService(),
      requestFromFunctionCall: async (name) => {
        throw new Error(`localHostService must not be reached for direct tool call ${name}`);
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

    await assert.rejects(
      proxy.requestFromFunctionCall("grep", JSON.stringify({ pattern: "x", "-C": "1" })),
      /execute.*tools\.grep/u,
    );
    await assert.rejects(
      proxy.requestFromFunctionCall("read_file", JSON.stringify({ path: "a.ts", offset: 1 })),
      /execute.*tools\.read_file/u,
    );
    await assert.rejects(
      proxy.requestFromFunctionCall("create_automation", "{}"),
      /tools\.desktop\.create_automation.*describe\("desktop\.create_automation"\)/u,
    );
    await assert.rejects(
      proxy.requestFromFunctionCall("unknown", "{}"),
      /Unknown tool: unknown.*execute/u,
    );
  });

  test("preserves multi-tool execute outputs >32 KiB without outer re-truncation and spills archive when truncated", async () => {
    const archived: Array<{ toolCallId?: string; content: string }> = [];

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

    const options = codeModeOptions(
      proxy,
      [
        executeCall(
          "call_exec_dynamic",
          `
        const files = await Promise.all(["a", "b", "c", "d", "e"].map((path) => tools.read_file({ path })));
        return Object.fromEntries(files.map(({ path, content }) => [path, content]));
      `,
        ),
      ],
      [
        executeCall(
          "call_exec_spill",
          `
        const file = await tools.read_file({ path: "big" });
        return { small: "kept-intact", massive: file.content.repeat(6) };
      `,
        ),
      ],
    );
    options.persistToolOutputArchive = async (input) => {
      archived.push(input);
      return `/archive/${input.toolCallId ?? "out"}.txt`;
    };
    const seenToolMessages = new Map<string, string>();
    const startRound = options.llmTransport.startToolAgentRound;
    options.llmTransport.startToolAgentRound = async (config, state, tools) => {
      for (const message of state.messages) {
        if (
          message &&
          typeof message === "object" &&
          !Array.isArray(message) &&
          message.role === "tool"
        ) {
          seenToolMessages.set(String(message.tool_call_id), String(message.content));
        }
      }
      return startRound(config, state, tools);
    };
    const runtime = new AgentRuntime(options);
    const result = await runtime.submitUserTurn("run");
    assert.equal(result.kind, "completed");
    const firstMsg = seenToolMessages.get("call_exec_dynamic") ?? "";
    assert.ok(
      Buffer.byteLength(firstMsg, "utf8") > 40 * 1024,
      `expected >40KiB, got ${Buffer.byteLength(firstMsg, "utf8")} bytes: ${firstMsg.slice(0, 300)}`,
    );
    assert.ok(!firstMsg.includes("truncated"));
    assert.match(firstMsg, /=== a ===\nheader-a\n/u);
    assert.match(firstMsg, /=== e ===\nheader-e\n/u);

    assert.equal(archived.length, 1);
    assert.equal(archived[0]?.toolCallId, "call_exec_spill");
    assert.ok(Buffer.byteLength(archived[0]!.content, "utf8") > 50 * 1024);
    const secondMsg = seenToolMessages.get("call_exec_spill") ?? "";
    assert.match(secondMsg, /=== small ===\nkept-intact/u);
    assert.match(secondMsg, /truncated \d+ bytes of "massive"/u);
    assert.match(secondMsg, /Full output archived at: \/archive\/call_exec_spill\.txt/u);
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

    const runtime = new AgentRuntime(
      codeModeOptions(proxy, [
        executeCall(
          "shell",
          `
        const res = await tools.shell({ command: "pnpm test", reason: "Run tests" });
        let spawnErr = null;
        try {
          await tools.shell({ command: "spawn-fail", reason: "Trigger spawn error" });
        } catch (err) {
          spawnErr = String(err.message || err);
        }
        return { exitCode: res.exitCode, output: res.output, spawnErr };
      `,
        ),
      ]),
    );
    const result = await runtime.submitUserTurn("check shell");
    assert.equal(result.kind, "completed");
    assert.equal(result.toolExecutions[0]?.failed, false);
    assert.deepEqual(JSON.parse(result.toolExecutions[0]?.output ?? "{}"), {
      exitCode: 1,
      output: "test failed: 1 assertion",
      spawnErr: "spawn EACCES",
    });
  });

  test("apply_patch is exposed as a Code Mode tool only when options.applyPatch is enabled", async () => {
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
    proxy.setModelProfile({
      name: "demo-model",
      capabilities: ["languageModel"],
      source: "catalog",
    });
    await proxy.refreshCaches();

    const namesWithout = proxy.codeModeToolDescriptors().map((d) => d.canonicalName);
    assert.equal(namesWithout.includes("apply_patch"), false);
    assert.equal(namesWithout.includes("edit_file"), true);

    proxy.setModelProfile({
      name: "demo-model",
      capabilities: ["languageModel"],
      applyPatch: true,
      source: "catalog",
    });
    const namesWith = proxy.codeModeToolDescriptors().map((d) => d.canonicalName);
    assert.equal(namesWith.includes("apply_patch"), true);
    assert.equal(namesWith.includes("edit_file"), false);
    assert.equal(namesWith.includes("create_file"), false);
    assert.equal(namesWith.includes("delete_file"), false);
    assert.deepEqual(toolNames(proxy.toolDefinitionsJson()), [EXECUTE_TOOL_NAME]);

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

  test("SET_THREAD_TITLE_TOOL is scoped under the spirit built-in server", async () => {
    const proxy = new HostToolExecutorProxy(makeStubPeer());
    proxy.setLocalHostService(makeStubLocalService());
    proxy.setBuiltInLazyTools([SET_THREAD_TITLE_TOOL]);
    await proxy.refreshCaches();

    const descriptor = proxy
      .codeModeToolDescriptors()
      .find((entry) => entry.toolName === "set_thread_title");
    assert.ok(descriptor);
    assert.equal(descriptor.canonicalName, "built-in:spirit/set_thread_title");
    assert.equal(descriptor.jsPath, "spirit.set_thread_title");

    const catalog = buildMcpCatalogSystemMessage(proxy.mcpToolCatalogSnapshot());
    assert.ok(catalog);
    assert.ok(catalog.includes('<built-in-server name="spirit" displayName="Spirit">'));
    assert.ok(catalog.includes('<tool path="spirit.set_thread_title">'));

    const innerReq = await proxy.requestFromCodeModeInnerCall(
      "built-in:spirit/set_thread_title",
      JSON.stringify({ title: "Release checklist" }),
    );
    assert.deepEqual(innerReq, { name: "set_thread_title", title: "Release checklist" });
  });

  test("default reserved root keys match the built-in Code Mode tool names", () => {
    const builtInNames = new Set([
      ...toolNames(
        buildBuiltinHostToolDefinitions({
          shellDisplayName: "bash",
          commandParameterDescription: "Command to execute.",
          backgroundTasksEnabled: true,
          subagentEnabled: true,
        }),
      ),
      ...toolNames(buildTodoHostToolDefinitions()),
      ...toolNames(buildDreamHostToolDefinitions()),
      ...toolNames(buildLspHostToolDefinitions()),
      APPLY_PATCH_HOST_TOOL_NAME,
      FETCH_MCP_RESOURCE_TOOL_NAME,
    ]);
    assert.deepEqual([...DEFAULT_CODE_MODE_RESERVED_ROOT_KEYS].sort(), [...builtInNames].sort());
  });
});
