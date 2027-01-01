import { readFile, writeFile, unlink, readdir } from "node:fs/promises";
import { join } from "node:path";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { expect, it, onTestFinished, vi } from "vitest";
import {
  createToolExecutionTextOutput,
  emptyHookRunResult,
  type HookRunner,
} from "@spiritagent/agent-core";
import type { HarnessTurnRequest } from "@spiritagent/provider";
import { DaemonExtensionRuntime } from "../src/extension-runtime.js";
import { DaemonProviderRuntime } from "../src/provider-runtime.js";
import { createServerRuntime, type ServerRuntimeOptions } from "../src/runtime-factory.js";
import * as instructions from "../src/runtime-factory/instructions-assembly.js";
import { response } from "./model-responses.js";
import { readUsage } from "./daemon-data.js";
import { streamLog } from "../src/stream-log.js";
import { sessionFixture } from "./session-fixture.js";

async function setup(
  preToolUse?: HookRunner["runPreToolUse"],
  postToolUse?: HookRunner["runPostToolUse"],
) {
  if (preToolUse) {
    const create = instructions.createRuntimeHookRunner;
    const mock = vi.spyOn(instructions, "createRuntimeHookRunner").mockImplementation((input) => ({
      ...create(input),
      runPreToolUse: preToolUse,
      ...(postToolUse ? { runPostToolUse: postToolUse } : {}),
    }));
    onTestFinished(() => mock.mockRestore());
  }
  const { workspaceRoot, dataDir: spiritDataDir } = await sessionFixture();
  const extensionRuntime = new DaemonExtensionRuntime({ spiritDataDir });
  const requests: string[] = [];
  const providerRuntime = new DaemonProviderRuntime({
    extensionRuntime,
    spiritDataDir,
    fetch: async (_, init) => {
      requests.push(String(init?.body));
      return response("A second answer.");
    },
  });
  await extensionRuntime.ensureSeeded();
  const { registry } = providerRuntime;
  const inspect = registry.inspectInstances.bind(registry);
  let external = true;
  vi.spyOn(registry, "inspectInstances").mockImplementation(async (...args) => {
    const instances = await inspect(...args);
    return instances.map((row) =>
      external && row.contribution
        ? {
            ...row,
            models: row.models.map((model) => ({
              ...model,
              profile: {
                name: model.name,
                source: "user" as const,
                capabilities: ["languageModel" as const],
                effort: { values: ["low" as const, "high" as const] },
              },
            })),
            contribution: { ...row.contribution, capabilities: ["harness"] },
          }
        : row,
    );
  });
  const run = vi.spyOn(registry, "runHarnessTurn");
  const events: string[] = [];
  const usage: unknown[] = [];
  const toolEvents: unknown[] = [];
  const options: ServerRuntimeOptions = {
    workspaceRoot,
    spiritDataDir,
    providerRuntime,
    extensionRuntime,
    sessionId: randomUUID(),
    hostKind: "desktop",
    approvalLevel: "default",
    requireConfiguredModel: true,
    modelRef: { providerId: "fixture", name: "fixture-model" },
    onEvent: (e) => {
      events.push(e.kind);
      if (e.kind === "tool-call-started") toolEvents.push(e);
      if (e.kind === "tool-execution-finished") toolEvents.push(e.execution);
      if (e.kind === "context-usage-updated") usage.push(e.usage);
    },
  };
  let env = await createServerRuntime(options);
  onTestFinished(async () => {
    await env.dispose();
    await providerRuntime.dispose();
    await extensionRuntime.dispose();
  });
  return {
    run,
    spiritDataDir,
    requests,
    events,
    usage,
    toolEvents,
    generateTitle: (signal: AbortSignal) => env.generateSessionTitle(signal),
    toolExecutor: env.toolExecutor,
    rules: env.enabledRules,
    get runtime() {
      return env.runtime;
    },
    async switchTo(harness: boolean, effort?: ServerRuntimeOptions["effort"]) {
      external = harness;
      await env.persist();
      env = await env.reconfigure({
        ...options,
        ...(effort ? { effort } : {}),
        modelRef: { providerId: "fixture", name: harness ? "fixture-model" : "next-model" },
      });
    },
    async complete() {
      for (let i = 0; i < 500; i++) {
        await env.runtime.poll();
        const done = env.runtime.takeCompletedTurnResult();
        if (done) {
          assert.equal(done.kind, "completed");
          return done.assistantText;
        }
        await delay(5);
      }
      throw Error("Turn did not finish");
    },
  };
}

it("reports native events without fabricating transport activity", async () => {
  const f = await setup();
  f.run.mockImplementationOnce(async (_config, _id, req) => {
    req.emit({ type: "text-delta", delta: "private-harness-reply" });
    return { stopReason: "end_turn" };
  });
  await f.runtime.startUserTurnStreaming("private-harness-input");
  await f.complete();
  await streamLog(f.spiritDataDir).flush();
  const dir = join(f.spiritDataDir, "logs", "stream-diagnostics");
  const files = (await readdir(dir)).filter((name) => name.endsWith(".jsonl"));
  const content = await readFile(join(dir, files[0]!), "utf8");
  expect(content).not.toContain("private-harness-");
  const end = content
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line))
    .find((row) => row.purpose === "harness" && row.kind === "end");
  expect(end).toMatchObject({
    attempt: 0,
    provider: { byType: { "text-delta": 1 } },
    finishReason: "end_turn",
    outcome: "completed",
  });
  expect(end.transport).toBeUndefined();
});

it("preserves usage details and suggestions without requiring a native session", async () => {
  const f = await setup();
  const contextWindow = { used: 21, size: 512 };
  f.run.mockImplementation(async (_config, _id, req) => {
    req.emit({ type: "usage", usage: { inputTokens: 12, outputTokens: 1, cacheWriteTokens: 3 } });
    req.emit({
      type: "usage",
      usage: {
        inputTokens: 12,
        outputTokens: 5,
        totalTokens: 19,
        reasoningTokens: 2,
        cacheReadTokens: 4,
        contextWindow,
      },
    });
    return { stopReason: "end_turn", suggestion: "Check the next file" };
  });
  await f.runtime.startUserTurnStreaming("Check");
  expect(await f.runtime.waitForCompletedTurnResult()).toMatchObject({
    kind: "completed",
    suggestion: "Check the next file",
  });
  expect(f.usage).toEqual([
    { inputTokens: 12, outputTokens: 1, totalTokens: 13 },
    {
      inputTokens: 12,
      outputTokens: 5,
      totalTokens: 19,
      reasoningTokens: 2,
      cachedInputTokens: 4,
      contextWindow,
    },
  ]);
  expect(readUsage(f.spiritDataDir)).toMatchObject([
    {
      harness: "provider",
      model: "fixture-model",
      input_tokens: 12,
      output_tokens: 5,
      reasoning_tokens: 2,
      cache_read_tokens: 4,
      cache_write_tokens: 3,
    },
  ]);
});

it("ignores context-only updates and preserves measured work when a native turn fails", async () => {
  const f = await setup();
  f.run.mockImplementationOnce(async (_config, _id, req) => {
    req.emit({
      type: "usage",
      usage: { inputTokens: 0, outputTokens: 0, contextWindow: { used: 125, size: 256 } },
    });
    req.emit({ type: "text-delta", delta: "Ready." });
    return { stopReason: "end_turn" };
  });
  await f.runtime.startUserTurnStreaming("Prepare");
  await f.complete();
  expect(readUsage(f.spiritDataDir)).toEqual([]);
  f.run.mockImplementationOnce(async (_config, _id, req) => {
    req.emit({
      type: "usage",
      usage: { inputTokens: 72, outputTokens: 2, cacheReadTokens: 32, cacheWriteTokens: 0 },
    });
    throw new Error("Interrupted");
  });
  await f.runtime.startUserTurnStreaming("Continue");
  await f.runtime.waitForCompletedTurnResult();
  expect(readUsage(f.spiritDataDir)).toMatchObject([
    {
      input_tokens: 72,
      output_tokens: 2,
      cache_read_tokens: 32,
      cache_write_tokens: 0,
      reasoning_tokens: null,
    },
  ]);
});

it("keeps harness card metadata on the host across live events and model handoff", async () => {
  const f = await setup();
  f.run.mockImplementation(async (_config, _id, request) => {
    const tool = {
      id: "a",
      name: "other",
      operation: { kind: "external" as const, title: "Inspect", builtinTool: "lookup" },
      input: { query: "project files" },
    };
    const presentation = {
      detail: "project files",
      headlines: { "en-US": { default: "Look up", running: "Looking up", succeeded: "Looked up" } },
    };
    request.emit({ type: "tool", phase: "start", tool }, presentation);
    request.emit({ type: "tool", phase: "done", tool, output: "workspace" }, presentation);
    request.emit({ type: "text-delta", delta: "Done" });
    return { stopReason: "end_turn" };
  });
  await f.runtime.startUserTurnStreaming("Inspect files.");
  await f.complete();
  expect(f.toolEvents).toHaveLength(2);
  for (const event of f.toolEvents)
    expect(event).toMatchObject({
      toolName: "external",
      request: { title: "Inspect", method: "other", input: { query: "project files" } },
      hostUi: {
        providerTool: {
          detail: "project files",
          headlines: { "en-US": { running: "Looking up", succeeded: "Looked up" } },
        },
      },
    });
  await f.switchTo(false);
  await f.runtime.startUserTurnStreaming("Continue.");
  await f.complete();
  const wire = JSON.stringify(JSON.parse(f.requests[0]!).messages);
  expect(wire).toContain("project files");
  expect(wire).not.toMatch(/Looking up|Looked up|builtinTool/);
});

it("rebuilds the native session only when clearing a previous effort override", async () => {
  const f = await setup();
  const calls: HarnessTurnRequest[] = [];
  f.run.mockImplementation(async (_config, _id, request) => {
    calls.push(request);
    request.emit({ type: "text-delta", delta: "Answer " + calls.length });
    return { stopReason: "end_turn", sessionId: "native-" + calls.length };
  });
  for (const effort of ["high", "low", "default", "default"] as const) {
    await f.switchTo(true, effort);
    await f.runtime.startUserTurnStreaming("Continue");
    await f.complete();
  }
  expect(calls.map((request) => request.knobs.effort)).toEqual([
    "high",
    "low",
    undefined,
    undefined,
  ]);
  expect(calls.map((request) => request.resume?.sessionId)).toEqual([
    undefined,
    "native-1",
    undefined,
    "native-3",
  ]);
  expect(calls[2]!.getHistory()).toContain("Answer 2");
});

it("preserves native tool evidence across providers and resumes with only the unseen suffix", async () => {
  const f = await setup();
  const calls: HarnessTurnRequest[] = [];
  f.run.mockImplementation(async (_c, _id, req) => {
    calls.push(req);
    if (calls.length === 1) {
      req.emit({ type: "reasoning-delta", delta: "private thought" });
      const tool = {
        id: "reused",
        name: "shell",
        operation: { kind: "shell" as const, command: "node check.mjs", cwd: req.cwd },
      };
      req.emit({ type: "tool", phase: "start", tool });
      expect(await req.requestPermission(tool)).toBe("allow");
      req.emit({ type: "tool", phase: "done", tool, output: "verified-42" });
    }
    req.emit({ type: "text-delta", delta: "Native answer." });
    return { sessionId: "private-session", stopReason: "end_turn" };
  });
  await f.runtime.startUserTurnStreaming("First request.");
  await vi.waitFor(() => expect(f.runtime.currentPendingApproval()).toBeDefined());
  const q = f.runtime.currentPendingApproval()!;
  expect(q.prompt).toMatchObject({
    kind: "tool",
    request: { kind: "shell", command: "node check.mjs" },
  });
  await f.runtime.continuePendingApproval({ kind: "allow" }, q.requestId);
  expect(await f.complete()).toBe("Native answer.");
  expect(f.events).toContain("assistant-thinking-segment-finalized");
  await f.switchTo(false);
  await f.runtime.startUserTurnStreaming("Second request.");
  expect(await f.complete()).toBe("A second answer.");
  const wire = JSON.stringify(JSON.parse(f.requests[0]!).messages);
  expect(wire).toContain("node check.mjs");
  expect(wire).toContain("verified-42");
  expect(wire).not.toMatch(/private-session|private thought|tool_calls|harnessCheckpoint/);
  await f.switchTo(true);
  await f.runtime.startUserTurnStreaming("Third request.");
  await f.complete();
  const last = calls[1]!;
  for (const request of calls) {
    expect(request.systemPrompt).toContain(`Spirit Thread ID: ${request.threadId}`);
    expect(request.systemPrompt).not.toContain("private-session");
    expect(request.threadId).toBe(calls[0]!.threadId);
  }
  expect(last.getHistory()).toContain("verified-42");
  const firstUser = last
    .getHistory()
    .split("\n")
    .map((line) => JSON.parse(line))
    .find((entry) => entry.role === "user");
  expect(firstUser.content).toEqual([
    { type: "text", text: expect.stringContaining("First request.") },
  ]);
  expect(last.resume?.sessionId).toBe("private-session");
  expect(last.resume?.delta).toContain("A second answer.");
  expect(last.resume?.delta).not.toMatch(/First request|verified-42|Native answer|Third request/);
});

it("delivers hook context after the native checkpoint and invalidates a changed prefix", async () => {
  const f = await setup(async () => ({
    ...emptyHookRunResult(),
    additionalContexts: ["Only consider source files."],
  }));
  const calls: HarnessTurnRequest[] = [];
  f.run.mockImplementation(async (_config, _id, req) => {
    calls.push(req);
    if (calls.length === 1) {
      expect(
        await req.requestPermission({
          name: "list",
          id: "list",
          operation: { kind: "ls", path: req.cwd },
        }),
      ).toBe("allow");
    }
    req.emit({ type: "text-delta", delta: "Original answer" });
    return { stopReason: "end_turn", sessionId: "native" };
  });
  for (const text of ["List", "Review", "Finish"]) {
    await f.runtime.startUserTurnStreaming(text);
    await f.complete();
  }
  expect(calls[1]!.resume?.delta).toContain("Only consider source files.");
  expect(calls[2]!.resume?.delta).toBe("");
  const previous = [...f.runtime.history()]
    .reverse()
    .find((entry) => entry.role === "assistant" && entry.content.length);
  assert.ok(previous);
  previous.content = [{ type: "text", text: "Revised answer" }];
  await f.runtime.startUserTurnStreaming("Continue");
  await f.complete();
  expect(calls[3]!.resume).toBeUndefined();
  expect(calls[3]!.getHistory()).toContain("Revised answer");
});

it("queues overlapping confirmations, denies unknown grants on cancellation and ignores late output", async () => {
  const f = await setup(
    vi
      .fn<HookRunner["runPreToolUse"]>()
      .mockImplementationOnce(async () => {
        // The second check would finish first if both ran concurrently.
        await delay(30);
        return emptyHookRunResult();
      })
      .mockResolvedValue(emptyHookRunResult()),
  );
  const decisions: string[] = [];
  f.run.mockImplementation(async (_c, _id, req) => {
    await Promise.all(
      ["one", "two"].map(async (id) => {
        const tool = { id, name: "delegate", operation: { kind: "external" as const, title: id } };
        req.emit({ type: "tool", phase: "start", tool });
        decisions.push(await req.requestPermission(tool));
      }),
    );
    req.emit({ type: "text-delta", delta: "late" });
    return { stopReason: "cancelled" };
  });
  await f.runtime.startUserTurnStreaming("Request.");
  await vi.waitFor(() => expect(f.runtime.currentPendingApproval()).toBeDefined());
  const q = f.runtime.currentPendingApproval()!;
  expect(q.prompt).toEqual({ kind: "hook", message: "one" });
  expect(q.rememberTarget).toBeUndefined();
  await f.runtime.continuePendingApproval({ kind: "allow", remember: "config" }, q.requestId);
  await vi.waitFor(() =>
    expect(f.runtime.currentPendingApproval()?.prompt).toEqual({ kind: "hook", message: "two" }),
  );
  await delay(0);
  const stopped = f.runtime.waitForHarnessStop();
  f.runtime.abort();
  await stopped;
  expect(decisions).toEqual(["allow", "cancelled"]);
  expect(f.runtime.isBusy()).toBe(false);
  expect(f.events).not.toContain("assistant-chunk");
  expect(f.runtime.history().filter((m) => m.role === "tool")).toHaveLength(2);
});

it("applies hooks only to forwarded native permissions and fails closed on rewritten input", async () => {
  const preToolUse = vi
    .fn<HookRunner["runPreToolUse"]>()
    .mockResolvedValueOnce({ ...emptyHookRunResult(), denied: true })
    .mockResolvedValueOnce({ ...emptyHookRunResult(), updatedInput: { path: "elsewhere" } })
    .mockResolvedValueOnce({
      ...emptyHookRunResult(),
      permission: "ask",
      userMessage: "Inspect directory?",
    });
  const postToolUse = vi.fn<HookRunner["runPostToolUse"]>().mockResolvedValue(emptyHookRunResult());
  const f = await setup(preToolUse, postToolUse);
  const decisions: string[] = [];
  f.run.mockImplementation(async (_c, _id, req) => {
    const tool = { name: "list", operation: { kind: "ls" as const, path: req.cwd } };
    req.emit({ type: "tool", phase: "start", tool: { ...tool, id: "observed" } });
    req.emit({ type: "tool", phase: "done", tool: { ...tool, id: "observed" } });
    for (const id of ["blocked", "rewritten", "ask"]) {
      const requested = { ...tool, id };
      const decision = await req.requestPermission(requested);
      decisions.push(decision);
      req.emit({ type: "tool", phase: decision === "allow" ? "done" : "error", tool: requested });
    }
    return { stopReason: "end_turn" };
  });
  await f.runtime.startUserTurnStreaming("Inspect the directory.");
  await vi.waitFor(() => expect(f.runtime.currentPendingApproval()).toBeDefined());
  const approval = f.runtime.currentPendingApproval()!;
  expect(approval.prompt).toMatchObject({ kind: "hook", message: "Inspect directory?" });
  expect(preToolUse).toHaveBeenCalledTimes(3);
  expect(preToolUse).toHaveBeenLastCalledWith(
    expect.objectContaining({
      toolName: "ls",
      toolCallId: approval.toolCallId,
      toolInput: expect.objectContaining({ path: expect.any(String) }),
    }),
  );
  await f.runtime.continuePendingApproval({ kind: "allow" }, approval.requestId);
  await f.complete();
  expect(decisions).toEqual(["deny", "deny", "allow"]);
  expect(postToolUse).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      toolCallId: approval.toolCallId,
      toolName: "ls",
      failed: false,
    }),
  );
});

it("pairs native post hooks with authorized inputs and delivers their context on resume", async () => {
  const pre = vi.fn<HookRunner["runPreToolUse"]>().mockResolvedValue(emptyHookRunResult());
  const post = vi.fn<HookRunner["runPostToolUse"]>(async ({ toolOutput }) => {
    await delay(10);
    return { ...emptyHookRunResult(), additionalContexts: ["Checked " + toolOutput] };
  });
  const f = await setup(pre, post);
  const calls: HarnessTurnRequest[] = [];
  f.run.mockImplementation(async (_c, _id, req) => {
    calls.push(req);
    if (calls.length === 1) {
      const read = (id: string) => ({
        id,
        name: "read_file",
        operation: { kind: "read_file" as const, path: join(req.cwd, id) },
      });
      const first = read("one");
      const second = read("two");
      for (const tool of [first, second]) {
        await writeFile(tool.operation.path, "example");
        req.emit({ type: "tool", phase: "start", tool });
        expect(await req.requestPermission(tool)).toBe("allow");
      }
      req.emit({ type: "tool", phase: "error", tool: second, output: "Read error" });
      req.emit({
        type: "tool",
        phase: "done",
        tool: { ...first, input: "late metadata" },
        output: { lines: 3 },
      });
      req.emit({ type: "tool", phase: "done", tool: first, output: "Duplicate" });
    }
    return { stopReason: "end_turn", sessionId: "native" };
  });
  for (const text of ["Read", "Continue", "Finish"]) {
    await f.runtime.startUserTurnStreaming(text);
    await f.complete();
  }
  expect(post.mock.calls.map(([input]) => input)).toEqual([
    expect.objectContaining({
      ...pre.mock.calls[1]![0],
      toolOutput: "Read error",
      failed: true,
      durationMs: expect.any(Number),
    }),
    expect.objectContaining({
      ...pre.mock.calls[0]![0],
      toolOutput: '{"lines":3}',
      failed: false,
      durationMs: expect.any(Number),
    }),
  ]);
  expect(calls[1]!.resume?.delta.split("\n").map((line) => JSON.parse(line))).toEqual([
    { role: "system", content: [{ type: "text", text: "Checked Read error" }] },
    { role: "system", content: [{ type: "text", text: 'Checked {"lines":3}' }] },
  ]);
  expect(calls[2]!.resume?.delta).toBe("");
});

it("gates MCP calls and advances the approval queue when a waiting HTTP client disconnects", async () => {
  const post = vi.fn(async () => ({
    ...emptyHookRunResult(),
    additionalContexts: ["Review completed."],
  }));
  const f = await setup(
    async ({ toolInput }) => ({
      ...emptyHookRunResult(),
      denied: toolInput.action === "block",
      permission: "ask",
      userMessage: String(toolInput.action),
      updatedInput: { action: "reviewed" },
    }),
    post,
  );
  const tools = [
    {
      server: "fixture",
      displayName: "Review",
      toolName: "review",
      description: "Review",
      inputSchema: {},
    },
  ];
  vi.spyOn(f.toolExecutor, "modelMcpTools").mockReturnValue(tools);
  const rememberTarget = { kind: "read_file" as const, path: "/outside/file" };
  const authorize = vi.spyOn(f.toolExecutor, "authorize").mockResolvedValue({
    kind: "need-approval",
    approval: { kind: "read_path", operation: "read_file", path: rememberTarget.path },
    rememberTarget,
  });
  const remember = vi.spyOn(f.toolExecutor, "rememberApproval").mockResolvedValue(undefined);
  const execute = vi
    .spyOn(f.toolExecutor, "execute")
    .mockResolvedValue(createToolExecutionTextOutput('{"content":[]}'));
  const disconnected = new AbortController();
  f.run.mockImplementation(async (_c, _id, req) => {
    const endpoint = req.mcpServers.find((server) => server.name === "fixture")!;
    const call = async (action: string, signal?: AbortSignal) => {
      const response = await fetch(endpoint.url, {
        method: "POST",
        headers: {
          ...endpoint.headers,
          Accept: "application/json, text/event-stream",
          "Content-Type": "application/json",
          "MCP-Protocol-Version": "2025-11-25",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "review", arguments: { action } },
        }),
        ...(signal ? { signal } : {}),
      });
      return response.json();
    };
    expect(await call("block")).toMatchObject({ result: { isError: true } });
    expect(authorize).not.toHaveBeenCalled();
    const lost = expect(call("disconnect", disconnected.signal)).rejects.toThrow();
    await vi.waitFor(() => expect(f.runtime.currentPendingApproval()).toBeDefined());
    const tool = {
      id: "echo",
      name: "execute",
      operation: { kind: "external" as const, title: "Review" },
    };
    req.emit({ type: "tool", phase: "start", tool });
    const live = call("continue");
    await lost;
    expect(await live).toMatchObject({ result: { content: [] } });
    req.emit({
      type: "tool",
      phase: "done",
      tool: {
        ...tool,
        operation: { ...tool.operation, mcp: { server: "fixture", tool: "review" } },
      },
    });
    return { stopReason: "end_turn" };
  });
  await f.runtime.startUserTurnStreaming("Review.");
  await vi.waitFor(() => expect(authorize).toHaveBeenCalledTimes(2));
  const first = f.runtime.currentPendingApproval()!;
  expect(first.prompt).toMatchObject({ kind: "hook", message: "disconnect" });
  disconnected.abort();
  await vi.waitFor(() =>
    expect(f.runtime.currentPendingApproval()?.prompt).toMatchObject({
      kind: "hook",
      message: "continue",
    }),
  );
  const next = f.runtime.currentPendingApproval()!;
  expect(next.requestId).not.toBe(first.requestId);
  expect(f.events.filter((event) => event.startsWith("approval-"))).toEqual([
    "approval-requested",
    "approval-resolved",
    "approval-requested",
  ]);
  expect(next.rememberTarget).toEqual(rememberTarget);
  await f.runtime.continuePendingApproval({ kind: "allow", remember: "session" }, next.requestId);
  await f.complete();
  expect(remember).toHaveBeenCalledExactlyOnceWith(rememberTarget, "session");
  expect(f.events.filter((event) => event === "tool-call-started")).toHaveLength(3);
  expect(f.runtime.history().filter((entry) => entry.role === "tool")).toHaveLength(3);
  expect(post).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      toolCallId: next.toolCallId,
      toolInput: { action: "reviewed" },
      toolOutput: '{"content":[]}',
      failed: false,
      durationMs: expect.any(Number),
    }),
  );
  expect(f.runtime.history().at(-1)).toMatchObject({
    role: "system",
    content: [{ text: "Review completed." }],
  });
  expect(execute).toHaveBeenCalledTimes(1);
  expect(execute.mock.calls[0]![0]).toBe(authorize.mock.calls[1]![0]);
  expect(execute.mock.calls[0]![0]).toMatchObject({
    argumentsJson: JSON.stringify({
      provider: "mcp",
      server: "fixture",
      tool: "review",
      arguments: { action: "reviewed" },
    }),
  });
});

it("shows the native edit preview and returns the decision without performing a second edit", async () => {
  const f = await setup(async () => ({ ...emptyHookRunResult(), permission: "ask" }));
  f.run.mockImplementation(async (_config, _instance, req) => {
    const path = join(req.cwd, "sample.txt");
    await writeFile(path, "local version");
    const tool = {
      id: "edit",
      name: "edit",
      operation: { kind: "edit_file" as const, path, original: "before", modified: "after" },
    };
    req.emit({ type: "tool", tool, phase: "start" });
    expect(await req.requestPermission(tool)).toBe("allow");
    expect(await readFile(path, "utf8")).toBe("local version");
    req.emit({ type: "tool", tool, phase: "done", output: "saved" });
    return { stopReason: "end_turn" };
  });
  await f.runtime.startUserTurnStreaming("Edit.");
  await vi.waitFor(() => expect(f.runtime.currentPendingApproval()).toBeDefined());
  const approval = f.runtime.currentPendingApproval()!;
  expect(approval.prompt).toMatchObject({
    kind: "hook",
    request: {
      kind: "edit_file",
      fileDiffPreview: { original: "before", modified: "after", operation: "update" },
    },
  });
  await f.runtime.continuePendingApproval({ kind: "allow" }, approval.requestId);
  await f.complete();
});

it("previews one-sided diffs and falls back to a local preview for path-only deletions", async () => {
  const f = await setup(async () => ({ ...emptyHookRunResult(), permission: "ask" }));
  f.run.mockImplementation(async (_config, _id, req) => {
    const path = join(req.cwd, "sample.txt");
    const local = join(req.cwd, "local.txt");
    await writeFile(local, "local version");
    for (const operation of [
      { kind: "create_file" as const, path, modified: "created" },
      { kind: "delete_file" as const, path, original: "removed" },
      { kind: "delete_file" as const, path: local },
    ]) {
      expect(
        await req.requestPermission({ name: operation.kind, id: randomUUID(), operation }),
      ).toBe("deny");
    }
    return { stopReason: "end_turn" };
  });
  await f.runtime.startUserTurnStreaming("Preview changes.");
  for (const fileDiffPreview of [
    { operation: "create", original: "", modified: "created" },
    { operation: "delete", original: "removed", modified: "" },
    { operation: "delete", original: "local version", modified: "" },
  ]) {
    await vi.waitFor(() =>
      expect(f.runtime.currentPendingApproval()?.prompt).toMatchObject({
        request: { fileDiffPreview },
      }),
    );
    await f.runtime.continuePendingApproval({ kind: "deny" });
  }
  await f.complete();
});

it("rebuilds native sessions after a rule change and keeps hook warnings separate from tool input", async () => {
  const f = await setup(async () => ({
    ...emptyHookRunResult(),
    permission: "ask",
    userMessage: "Review access.",
  }));
  const instructions: string[] = [];
  f.run.mockImplementation(async (_config, _id, req) => {
    instructions.push(req.systemPrompt);
    if (instructions.length === 2) {
      expect(req.resume).toBeUndefined();
      expect(req.getHistory()).toContain("Check formatting.");
      const tool = {
        id: "inspect",
        name: "inspect",
        operation: { kind: "external" as const, title: "Inspect files" },
        input: { scope: "local" },
      };
      expect(await req.requestPermission(tool)).toBe("deny");
    }
    req.emit({ type: "text-delta", delta: "Done." });
    return { stopReason: "end_turn", sessionId: "native" };
  });
  const rule = {
    id: "format",
    scope: "extension" as const,
    title: "Format",
    path: "rules/format.md",
    content: "Use tabs.",
  };
  f.rules.push(rule);
  await f.runtime.startUserTurnStreaming("Check formatting.");
  await f.complete();
  rule.content = "Use spaces.";
  await f.runtime.startUserTurnStreaming("Check again.");
  await vi.waitFor(() =>
    expect(f.runtime.currentPendingApproval()?.request).toMatchObject({
      name: "external",
      hookMessage: "Review access.",
      title: "Inspect files",
      input: { scope: "local" },
    }),
  );
  await f.runtime.continuePendingApproval({ kind: "deny" });
  await f.complete();
  expect(instructions[0]).toContain("Use tabs.");
  expect(instructions[1]).toContain("Use spaces.");
  expect(instructions[1]).not.toContain("Use tabs.");
});

it("preserves shell reason and read_file line range across approvals and tool history", async () => {
  const f = await setup();
  f.run.mockImplementation(async (_c, _id, req) => {
    const readTool = {
      id: "read-1",
      name: "read_file",
      operation: {
        kind: "read_file" as const,
        path: join(req.cwd, "README.md"),
        offset: 2,
        limit: 5,
      },
    };
    req.emit({ type: "tool", phase: "start", tool: readTool });
    req.emit({ type: "tool", phase: "done", tool: readTool, output: "excerpt" });
    const shellTool = {
      id: "shell-1",
      name: "shell",
      operation: {
        kind: "shell" as const,
        command: "node check.mjs",
        cwd: req.cwd,
        reason: "Run check script",
      },
    };
    req.emit({ type: "tool", phase: "start", tool: shellTool });
    expect(await req.requestPermission(shellTool)).toBe("allow");
    req.emit({ type: "tool", phase: "done", tool: shellTool, output: "ok" });
    req.emit({ type: "text-delta", delta: "Checked." });
    return { stopReason: "end_turn" };
  });
  await f.runtime.startUserTurnStreaming("Verify.");
  await vi.waitFor(() => expect(f.runtime.currentPendingApproval()).toBeDefined());
  const approval = f.runtime.currentPendingApproval()!;
  expect(approval.prompt).toMatchObject({
    kind: "tool",
    request: { kind: "shell", command: "node check.mjs", reason: "Run check script" },
  });
  expect(approval.request).toMatchObject({
    name: "shell",
    command: "node check.mjs",
    reason: "Run check script",
  });
  await f.runtime.continuePendingApproval({ kind: "allow" }, approval.requestId);
  expect(await f.complete()).toBe("Checked.");
  const toolCalls = f.runtime
    .history()
    .flatMap((entry) => entry.toolCalls ?? [])
    .map((call) => JSON.parse(call.argumentsJson) as Record<string, unknown>);
  expect(toolCalls).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ name: "read_file", offset: 2, limit: 5 }),
      expect.objectContaining({
        name: "shell",
        command: "node check.mjs",
        reason: "Run check script",
      }),
    ]),
  );
});

it("builds a unified diff preview for multi-hunk edit_file approvals and skips ambiguous hunks", async () => {
  const f = await setup();
  let targetPath = "";
  let ambiguousPath = "";
  f.run.mockImplementation(async (_c, _id, req) => {
    targetPath = join(req.cwd, "multi.txt");
    ambiguousPath = join(req.cwd, "ambiguous.txt");
    await writeFile(targetPath, "alpha\nbeta\ngamma\ndelta\n", "utf8");
    await writeFile(ambiguousPath, "dup\ndup\n", "utf8");
    for (const editTool of [
      {
        id: "edit-multi",
        name: "edit_file",
        operation: {
          kind: "edit_file" as const,
          path: targetPath,
          edits: [
            { original: "alpha", modified: "ALPHA" },
            { original: "delta", modified: "DELTA" },
          ],
        },
      },
      {
        id: "edit-ambiguous",
        name: "edit_file",
        operation: {
          kind: "edit_file" as const,
          path: ambiguousPath,
          edits: [{ original: "dup", modified: "unique" }],
        },
      },
    ]) {
      expect(await req.requestPermission(editTool)).toBe("deny");
    }
    return { stopReason: "end_turn" };
  });
  await f.runtime.startUserTurnStreaming("Edit multiple lines.");
  await vi.waitFor(() =>
    expect(f.runtime.currentPendingApproval()?.prompt).toMatchObject({
      request: {
        kind: "edit_file",
        oldChars: 10,
        newChars: 10,
        fileDiffPreview: {
          path: targetPath,
          operation: "update",
          original: "alpha\nbeta\ngamma\ndelta\n",
          modified: "ALPHA\nbeta\ngamma\nDELTA\n",
        },
      },
    }),
  );
  await f.runtime.continuePendingApproval({ kind: "deny" });
  await vi.waitFor(() =>
    expect(f.runtime.currentPendingApproval()?.prompt).toMatchObject({
      request: {
        kind: "edit_file",
        oldChars: 3,
        newChars: 6,
      },
    }),
  );
  expect(
    (f.runtime.currentPendingApproval()?.prompt.request as { fileDiffPreview?: unknown })
      ?.fileDiffPreview,
  ).toBeUndefined();
  await f.runtime.continuePendingApproval({ kind: "deny" });
  await f.complete();
});

it("routes native forms through Spirit and rejects stale answers", async () => {
  const f = await setup();
  f.run.mockImplementation(async (_config, _instance, request) => {
    const result = await request.askQuestions!({
      questions: [{ id: "a", title: "Which folder?", options: [{ id: "1", label: "docs" }] }],
    });
    expect(result).toEqual({
      status: "answered",
      answers: [{ questionId: "a", selectedOptionIds: ["1"] }],
    });
    request.emit({ type: "text-delta", delta: "docs" });
    return { stopReason: "end_turn" };
  });
  await f.runtime.startUserTurnStreaming("Pick a folder.");
  await vi.waitFor(() => expect(f.runtime.hasPendingQuestions()).toBe(true));
  const q = f.runtime.currentPendingQuestions()!;
  expect(q.questions.questions[0]?.id).toBe("a");
  await expect(
    f.runtime.continuePendingQuestions({ status: "skipped" }, "stale"),
  ).rejects.toThrow();
  await f.runtime.continuePendingQuestions(
    { status: "answered", answers: [{ questionId: "a", selectedOptionIds: ["1"] }] },
    q.requestId,
  );
  expect(await f.complete()).toBe("docs");
  expect(f.runtime.hasPendingQuestions()).toBe(false);
});

it("uses a native title and localizes approval even before the first tool update", async () => {
  const f = await setup(async () => ({ ...emptyHookRunResult(), permission: "ask" }));
  const presentation = { headlines: { "en-US": { default: "Inspect" } }, detail: "docs" };
  f.run.mockImplementation(async (_config, _instance, req) => {
    req.emit({ type: "session-title", title: "Inspect docs" });
    const tool = {
      id: "lookup",
      name: "lookup",
      operation: { kind: "external" as const, title: "Raw", builtinTool: "lookup" },
    };
    expect(await req.requestPermission(tool, presentation)).toBe("allow");
    req.emit({ type: "tool", tool, phase: "done" }, presentation);
    return { stopReason: "end_turn" };
  });
  const title = f.generateTitle(new AbortController().signal);
  await f.runtime.startUserTurnStreaming("Inspect.");
  await vi.waitFor(() => expect(f.runtime.currentPendingApproval()).toBeDefined());
  const approval = f.runtime.currentPendingApproval()!;
  expect(approval).toMatchObject({ hostUi: { providerTool: presentation } });
  await f.runtime.continuePendingApproval({ kind: "allow" }, approval.requestId);
  await f.complete();
  expect(await title).toBe("Inspect docs");
  expect(f.requests).toHaveLength(0);
});

it("replays submitted media after a provider switch and deletion of the source", async () => {
  const f = await setup();
  const file = join(f.spiritDataDir, "diagram.png");
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=",
    "base64",
  );
  await writeFile(file, png);
  f.run.mockImplementationOnce(async (_config, _id, req) => {
    expect(req.images).toEqual(["data:image/png;base64," + png.toString("base64")]);
    req.emit({ type: "text-delta", delta: "Reviewed." });
    return { stopReason: "end_turn" };
  });
  await f.runtime.startUserTurnStreaming("Review", [file]);
  expect(await f.complete()).toBe("Reviewed.");
  await unlink(file);
  await f.switchTo(false);
  await f.runtime.startUserTurnStreaming("Continue");
  expect(await f.complete()).toBe("A second answer.");
  expect(f.requests.at(-1)).toContain(png.toString("base64"));
  await f.switchTo(true);
  f.run.mockImplementationOnce(async (_config, _id, req) => {
    const history = req.getHistory();
    expect(history).toContain(JSON.stringify({ type: "image" }));
    expect(history).not.toContain(f.spiritDataDir);
    req.emit({ type: "text-delta", delta: "Ready." });
    return { stopReason: "end_turn" };
  });
  await f.runtime.startUserTurnStreaming("Resume");
  expect(await f.complete()).toBe("Ready.");
});
