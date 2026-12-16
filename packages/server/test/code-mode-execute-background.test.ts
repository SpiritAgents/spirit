import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, test } from "vitest";

import {
  setLlmFetchTransportOverrideForTests,
  type RuntimeEvent,
  type JsonValue,
} from "@spiritagent/agent-core";

import { createServerRuntime } from "../src/runtime-factory.js";

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  try {
    for (const cleanup of cleanups.splice(0).reverse()) {
      await cleanup();
    }
  } finally {
    setLlmFetchTransportOverrideForTests(undefined);
  }
});

function chatCompletionResponse(message: Record<string, unknown>, finishReason: string): Response {
  const delta: Record<string, unknown> = { role: "assistant" };
  if (typeof message.content === "string") {
    delta.content = message.content;
  }
  if (Array.isArray(message.tool_calls)) {
    delta.tool_calls = message.tool_calls.map((tc, index) => ({
      index,
      ...(tc as Record<string, unknown>),
    }));
  }
  const chunk1 = JSON.stringify({
    id: "chatcmpl-cm-fixture",
    object: "chat.completion.chunk",
    created: 0,
    model: "fixture-model",
    choices: [{ index: 0, delta, finish_reason: null }],
  });
  const chunk2 = JSON.stringify({
    id: "chatcmpl-cm-fixture",
    object: "chat.completion.chunk",
    created: 0,
    model: "fixture-model",
    choices: [{ index: 0, delta: {}, finish_reason: finishReason }],
    usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 },
  });
  return new Response(`data: ${chunk1}\n\ndata: ${chunk2}\n\ndata: [DONE]\n\n`, {
    status: 200,
    headers: { "Content-Type": "text/event-stream" },
  });
}

test("server runtime executes Code Mode scripts with lazy describe(), file reads, and unified execute background archiving", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "cm-srv-"));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  const workspaceRoot = path.join(root, "w");
  const spiritDataDir = path.join(root, "d");
  await Promise.all([
    mkdir(workspaceRoot, { recursive: true }),
    mkdir(spiritDataDir, { recursive: true }),
  ]);

  await writeFile(path.join(workspaceRoot, "hello.txt"), "alpha\nbeta\ngamma\n", "utf8");
  await writeFile(
    path.join(spiritDataDir, "config.json"),
    JSON.stringify({
      schemaVersion: 1,
      providers: [
        {
          id: "local-fixture",
          extensionId: "built-in/custom",
          provider: "custom",
          config: { protocol: "chat-completions", baseUrl: "http://127.0.0.1:1/v1" },
          credentials: { apiKey: { value: "fixture-key" } },
          manualModels: [{ name: "fixture-model" }],
        },
      ],
      activeModel: { providerId: "local-fixture", name: "fixture-model" },
    }),
  );

  const capturedBodies: Array<{ tools?: unknown[]; messages?: unknown[] }> = [];
  const scriptedResponses: Array<() => Response> = [
    () =>
      chatCompletionResponse(
        {
          role: "assistant",
          content: null,
          tool_calls: [
            {
              id: "call_cm_1",
              type: "function",
              function: {
                name: "execute",
                arguments: JSON.stringify({
                  code: `
                    const autoDoc = describe("desktop.create_automation");
                    const file = await tools.read_file({ path: "hello.txt" });
                    console.log("inspected", file.content.split("\\n").length, "lines");
                    return { hasAutoDoc: autoDoc.includes("tools.desktop.create_automation"), hasBeta: file.content.includes("beta") };
                  `,
                }),
              },
            },
          ],
        },
        "tool_calls",
      ),
    () =>
      chatCompletionResponse(
        {
          role: "assistant",
          content: null,
          tool_calls: [
            {
              id: "call_cm_bg",
              type: "function",
              function: {
                name: "execute",
                arguments: JSON.stringify({
                  code: `
                    console.log("starting background script");
                    const res = await tools.shell({ reason: "Short sleep", command: "sleep 0.2 && echo bg-finished" });
                    return { output: res.output.trim(), exitCode: res.exitCode };
                  `,
                  background: { type: true, delay: 0 },
                }),
              },
            },
          ],
        },
        "tool_calls",
      ),
    () => chatCompletionResponse({ role: "assistant", content: "Code Mode finished." }, "stop"),
  ];

  setLlmFetchTransportOverrideForTests(async (_input, init) => {
    capturedBodies.push(
      JSON.parse(String(init?.body)) as { tools?: unknown[]; messages?: unknown[] },
    );
    const next = scriptedResponses.shift();
    if (!next) {
      throw new Error(`Unexpected extra LLM request #${capturedBodies.length}`);
    }
    return next();
  });

  const events: RuntimeEvent<JsonValue>[] = [];
  const serverRuntime = await createServerRuntime({
    sessionId: randomUUID(),
    workspaceRoot,
    spiritDataDir,
    hostKind: "cli",
    approvalLevel: "bypass-approval",
    onEvent: (event) => events.push(event),
  });
  cleanups.push(() => serverRuntime.dispose());

  const turn = await serverRuntime.runtime.submitUserTurn("Run Code Mode checks");
  assert.equal(turn.kind, "completed");
  assert.equal(turn.assistantText, "Code Mode finished.");

  // Pure Code Mode exposes ONLY `execute` as a direct tool.
  const firstTools = (capturedBodies[0]?.tools ?? []) as Array<{ function?: { name?: string } }>;
  assert.deepEqual(
    firstTools.map((tool) => tool.function?.name),
    ["execute"],
  );

  const firstExec = turn.toolExecutions.find((e) => e.toolCallId === "call_cm_1");
  assert.ok(firstExec);
  assert.equal(firstExec.failed, false);
  assert.match(firstExec.output, /"hasAutoDoc": true/);
  assert.match(firstExec.output, /"hasBeta": true/);

  const bgExec = turn.toolExecutions.find((e) => e.toolCallId === "call_cm_bg");
  assert.ok(bgExec);
  assert.match(bgExec.output, /Task (starting|running)\./);
  assert.ok(bgExec.hostUi?.backgroundTask);
  assert.equal(bgExec.hostUi.backgroundTask.kind, "execute");
  assert.match(bgExec.hostUi.backgroundTask.outputPath, /execute-task_[a-f0-9]{12}\.log$/);

  // Wait for background execute task to finish and verify full raw output was archived.
  const taskId = bgExec.hostUi.backgroundTask.id;
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const rec = serverRuntime.runtime.backgroundTaskRecords().find((r) => r.id === taskId);
    if (rec?.status === "completed") break;
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
  const finalRec = serverRuntime.runtime.backgroundTaskRecords().find((r) => r.id === taskId);
  assert.equal(finalRec?.status, "completed", `task error: ${finalRec?.error}`);
  const archivedText = await readFile(finalRec!.outputPath, "utf8");
  assert.match(archivedText, /starting background script/);
  assert.match(archivedText, /bg-finished/);
});
