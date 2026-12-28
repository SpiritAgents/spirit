import assert from "node:assert/strict";
import { test } from "vitest";

import { type NestedAgentsNotification, type NestedAgentsTrackerPort } from "./nested-agents.js";
import {
  createLlmMessageContentFromText,
  llmMessageTextContent,
  createToolExecutionTextOutput,
} from "./ports.js";
import {
  createScriptedRuntimeOptions,
  toolCalls,
  finalResponse,
} from "./test-support/scripted-runtime-harness.js";
import { isJsonObject } from "./json-guards.js";
import { AgentRuntime } from "./runtime.js";
import { TOOL_OUTPUT_TRUNCATION_LABEL } from "./tool-agent.js";

function createFakeTracker(initial: Record<string, string> = {}): NestedAgentsTrackerPort & {
  toolCalls: Array<{ toolName: string; rawOutputLength: number; failed: boolean }>;
  workspaceFileBatches: string[][];
  state: Record<string, string>;
  nextNotifications: NestedAgentsNotification[];
} {
  const tracker = {
    toolCalls: [] as Array<{ toolName: string; rawOutputLength: number; failed: boolean }>,
    workspaceFileBatches: [] as string[][],
    state: { ...initial },
    nextNotifications: [] as NestedAgentsNotification[],
    discoverForToolCall(input: {
      toolName: string;
      request: unknown;
      rawOutput: string;
      failed: boolean;
    }) {
      tracker.toolCalls.push({
        toolName: input.toolName,
        rawOutputLength: input.rawOutput.length,
        failed: input.failed,
      });
      return tracker.nextNotifications;
    },
    discoverForWorkspaceFiles(paths: readonly string[]) {
      tracker.workspaceFileBatches.push([...paths]);
      return tracker.nextNotifications;
    },
    resetForCompaction() {
      tracker.state = {};
    },
    snapshotState() {
      return { ...tracker.state };
    },
    restoreState(next: Readonly<Record<string, string>>) {
      tracker.state = { ...next };
    },
  };
  return tracker;
}

test("discover nested instructions for every attached workspace file", async () => {
  const tracker = createFakeTracker();
  tracker.nextNotifications = [{ path: "/repo/packages/ui/AGENTS.md", reason: "new" }];
  const options = createScriptedRuntimeOptions({
    startToolAgentRound: async (_config, state) => finalResponse(state, "done"),
  });
  options.nestedAgentsTracker = tracker;
  const runtime = new AgentRuntime(options);
  await runtime.submitUserTurn(
    "check attachments",
    [],
    [
      {
        kind: "text",
        path: "/repo/packages/ui/button.tsx",
        totalBytes: 12,
        truncated: false,
        attachedAtUnixMs: 1,
        content: "export {};",
      },
      {
        kind: "image",
        path: "/repo/packages/ui/mock.png",
        attachedAtUnixMs: 2,
      },
    ],
  );

  assert.deepEqual(tracker.workspaceFileBatches, [
    ["/repo/packages/ui/button.tsx", "/repo/packages/ui/mock.png"],
  ]);
  const reminder = runtime
    .history()
    .find(
      (message) =>
        message.role === "system" &&
        llmMessageTextContent(message.content).includes("<nested_agents>"),
    );
  assert.ok(reminder);
  assert.ok(llmMessageTextContent(reminder.content).includes("/repo/packages/ui/AGENTS.md"));
});

test("only compaction that drops messages forgets previously seen instructions", async () => {
  const seen = { "/repo/packages/a/AGENTS.md": "abc" };
  const tracker = createFakeTracker(seen);
  let drop = false;
  const options = createScriptedRuntimeOptions({
    async compactForeground(_config, history) {
      const beforeLength = history.length;
      if (drop) history.shift();
      return {
        droppedMessages: beforeLength - history.length,
        beforeLength,
        afterLength: history.length,
      };
    },
  });
  options.nestedAgentsTracker = tracker;
  const runtime = new AgentRuntime(options, [
    { role: "user", content: createLlmMessageContentFromText("hello") },
  ]);
  await runtime.runForegroundCompaction();
  assert.deepEqual(tracker.snapshotState(), seen);
  drop = true;
  await runtime.runForegroundCompaction();
  assert.deepEqual(tracker.snapshotState(), {});
});

test("AgentRuntime persists, restores, transfers, and resets nestedAgentsTracker state", () => {
  const firstTracker = createFakeTracker({ "/repo/packages/a/AGENTS.md": "hash-1" });
  const baseOptions = (nestedAgentsTracker: NestedAgentsTrackerPort) => ({
    ...createScriptedRuntimeOptions({}),
    nestedAgentsTracker,
  });
  const runtime = new AgentRuntime(baseOptions(firstTracker));

  const archive = runtime.toArchive([], []);
  assert.deepEqual(archive.nestedAgentsSeen, { "/repo/packages/a/AGENTS.md": "hash-1" });

  const secondTracker = createFakeTracker();
  runtime.replaceHostOptions(baseOptions(secondTracker));
  assert.deepEqual(secondTracker.snapshotState(), { "/repo/packages/a/AGENTS.md": "hash-1" });

  runtime.replaceHistory([]);
  assert.deepEqual(secondTracker.snapshotState(), {});

  runtime.replaceFromArchive(archive);
  assert.deepEqual(secondTracker.snapshotState(), { "/repo/packages/a/AGENTS.md": "hash-1" });
});

test("an approved read discovers instructions from raw output and appends them after truncation", async () => {
  const tracker = createFakeTracker();
  const path = "/repo/packages/a/AGENTS.md";
  tracker.nextNotifications = [{ path, reason: "new" }];
  const output = "x".repeat(40_000);
  const archivePath = "/archive/read.txt";
  const call = { id: "read", name: "read_file", argumentsJson: '{"path":"packages/a/source.ts"}' };
  let modelInput: unknown;
  const options = createScriptedRuntimeOptions({
    async startToolAgentRound(_config, state) {
      if (!state.steps) return toolCalls(state, [call]);
      const last = state.messages.at(-1);
      if (isJsonObject(last)) modelInput = last.content;
      return finalResponse(state, "done");
    },
  });
  options.nestedAgentsTracker = tracker;
  options.toolExecutor.authorize = async () => ({
    kind: "need-approval",
    approval: { kind: "read_path", operation: "read_file", path: "packages/a/source.ts" },
  });
  options.toolExecutor.execute = async () => createToolExecutionTextOutput(output);
  let archived: string | undefined;
  options.persistToolOutputArchive = async ({ content }) => {
    archived = content;
    return archivePath;
  };
  const runtime = new AgentRuntime(options);
  assert.equal((await runtime.submitUserTurn("read source")).kind, "requires-approval");
  await runtime.continuePendingApproval({ kind: "allow" });
  assert.equal((await runtime.waitForCompletedTurnResult()).kind, "completed");
  assert.deepEqual(tracker.toolCalls, [
    { toolName: "read_file", rawOutputLength: output.length, failed: false },
  ]);
  assert.equal(archived, output);
  const tool = runtime.history().find((message) => message.role === "tool");
  assert.ok(tool);
  const text = llmMessageTextContent(tool.content);
  assert.equal(modelInput, text);
  assert.ok(text.length < output.length);
  assert.ok(text.includes(archivePath));
  assert.ok(text.includes(TOOL_OUTPUT_TRUNCATION_LABEL));
  assert.ok(text.includes(path));
  assert.ok(text.endsWith("</nested_agents>"));
});
