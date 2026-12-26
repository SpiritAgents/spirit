import { readFile, writeFile } from "node:fs/promises";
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
    onEvent: (e) => events.push(e.kind),
  };
  let env = await createServerRuntime(options);
  onTestFinished(async () => {
    await env.dispose();
    await providerRuntime.dispose();
    await extensionRuntime.dispose();
  });
  return {
    run,
    requests,
    events,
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
  expect(calls[2]!.history).toContain("Answer 2");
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
  expect(last.history).toContain("verified-42");
  const firstUser = last.history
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

it("queues overlapping confirmations, denies unknown grants on cancellation and ignores late output", async () => {
  const f = await setup();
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
  expect(f.runtime.currentPendingApproval()?.prompt).toEqual({ kind: "hook", message: "two" });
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
  const authorize = vi.spyOn(f.toolExecutor, "authorize").mockResolvedValue({ kind: "allowed" });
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
    const live = call("continue");
    await lost;
    expect(await live).toMatchObject({ result: { content: [] } });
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
  await f.runtime.continuePendingApproval({ kind: "allow" }, next.requestId);
  await f.complete();
  expect(post).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      toolCallId: next.toolCallId,
      toolInput: { action: "reviewed" },
      toolOutput: '{"content":[]}',
      failed: false,
      durationMs: expect.any(Number),
    }),
  );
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

it("refreshes enabled rules on native resume and keeps hook warnings separate from tool input", async () => {
  const f = await setup(async () => ({
    ...emptyHookRunResult(),
    permission: "ask",
    userMessage: "Review access.",
  }));
  const instructions: string[] = [];
  f.run.mockImplementation(async (_config, _id, req) => {
    instructions.push(req.instructions.join("\n"));
    if (req.resume) {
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
