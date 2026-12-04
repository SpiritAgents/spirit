import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "vitest";

import { setLlmFetchTransportOverrideForTests } from "@spiritagent/agent-core";

import { createEmbeddedAcpProviderHost } from "../src/provider-host.js";
import { createAcpRuntime } from "../src/runtime-factory.js";

function chatSseResponse(
  message: { content?: string | null; tool_calls?: Array<Record<string, unknown>> },
  finishReason: string,
  model = "fixture-model",
): Response {
  const delta: Record<string, unknown> = { role: "assistant" };
  if (typeof message.content === "string") {
    delta.content = message.content;
  }
  if (Array.isArray(message.tool_calls)) {
    delta.tool_calls = message.tool_calls.map((tc, index) => ({ index, ...tc }));
  }
  const chunk1 = JSON.stringify({
    id: "chatcmpl-acp-fixture",
    object: "chat.completion.chunk",
    created: 0,
    model,
    choices: [{ index: 0, delta, finish_reason: null }],
  });
  const chunk2 = JSON.stringify({
    id: "chatcmpl-acp-fixture",
    object: "chat.completion.chunk",
    created: 0,
    model,
    choices: [{ index: 0, delta: {}, finish_reason: finishReason }],
    usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
  });
  return new Response(`data: ${chunk1}\n\ndata: ${chunk2}\n\ndata: [DONE]\n\n`, {
    status: 200,
    headers: { "Content-Type": "text/event-stream" },
  });
}

test("ACP request uses the provider contribution display name instead of an SDK package", async () => {
  const spiritDataDir = mkdtempSync(join(tmpdir(), "af-"));
  const workspaceRoot = mkdtempSync(join(tmpdir(), "spirit-acp-host-prompt-ws-"));
  writeFileSync(
    join(spiritDataDir, "config.json"),
    JSON.stringify({
      schemaVersion: 1,
      providers: [
        {
          id: "studio-custom",
          extensionId: "built-in/custom",
          provider: "custom",
          config: { protocol: "chat-completions", baseUrl: "https://fixture.invalid/v1" },
          credentials: { apiKey: { value: "test-key" } },
          models: [{ name: "fixture-chat-1" }],
        },
      ],
      activeModel: { providerId: "studio-custom", name: "fixture-chat-1" },
    }),
  );

  const requestBodies: Array<Record<string, unknown>> = [];
  setLlmFetchTransportOverrideForTests(async (_input, init) => {
    requestBodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
    return chatSseResponse({ content: "ok" }, "stop", "fixture-chat-1");
  });

  let result: Awaited<ReturnType<typeof createAcpRuntime>> | undefined;
  try {
    result = await createAcpRuntime({ workspaceRoot, spiritDataDir }, () => {});
    const turn = await result.runtime.submitUserTurn("hello");
    assert.equal(turn.kind, "completed");
    const messages = requestBodies[0]?.messages;
    assert.ok(messages);
    const serializedMessages = JSON.stringify(messages);
    assert.match(serializedMessages, /The user's model is fixture-chat-1 from /);
    assert.doesNotMatch(serializedMessages, /@ai-sdk\//);
  } finally {
    await result?.dispose();
    setLlmFetchTransportOverrideForTests(undefined);
    rmSync(spiritDataDir, { recursive: true, force: true });
    rmSync(workspaceRoot, { recursive: true, force: true });
  }
});

test("ACP conditional service tier falls back and restores from real response usage", async () => {
  const spiritDataDir = mkdtempSync(join(tmpdir(), "at-"));
  const workspaceRoot = mkdtempSync(join(tmpdir(), "spirit-acp-tier-limit-ws-"));
  const extDir = mkdtempSync(join(tmpdir(), "spirit-acp-tier-ext-"));
  const captureKey = `__spiritAcpTierCapture_${Date.now()}_${Math.random().toString(36).slice(2)}`;
  const requestTiers: unknown[] = [];
  let requestCount = 0;
  (globalThis as Record<string, unknown>)[captureKey] = {
    record(tier: unknown) {
      requestTiers.push(tier);
      return requestCount++ === 0 ? 278529 : 1000;
    },
  };

  mkdirSync(join(extDir, ".spirit"), { recursive: true });
  writeFileSync(
    join(extDir, "package.json"),
    JSON.stringify({ name: "tier-probe-provider", version: "1.0.0", main: "index.mjs" }),
  );
  writeFileSync(join(extDir, "icon.svg"), `<svg xmlns="http://www.w3.org/2000/svg"></svg>\n`);
  writeFileSync(
    join(extDir, ".spirit", "extension.json"),
    JSON.stringify({
      schemaVersion: 1,
      sourceId: "built-in",
      name: "tier-probe-provider",
      version: "1.0.0",
      displayName: { message: "metadata.displayName" },
      description: { message: "metadata.description" },
      keywords: [{ message: "metadata.keyword" }],
      defaultLocale: "en",
      messages: {
        en: {
          metadata: {
            displayName: "Tier Probe Extension",
            description: "Synthetic provider for conditional service tier testing.",
            keyword: "provider",
          },
          provider: { displayName: "Tier Probe" },
        },
      },
      manifest: {
        supportedHosts: ["cli", "desktop"],
        requestedCapabilities: ["provider"],
        contributes: {
          providers: [
            {
              id: "tier-probe",
              displayName: { message: "provider.displayName" },
              icon: { type: "file", path: "icon.svg" },
              capabilities: ["chat"],
              models: { catalog: false, manual: true },
              credentialSlots: [],
              connectForm: { fields: [] },
            },
          ],
        },
      },
    }),
  );
  writeFileSync(
    join(extDir, "index.mjs"),
    `export function activate() {
      return {
        providers: {
          "tier-probe": {
            async createInstance() {
              return {
                chat: {
                  async *streamTurn(request) {
                    const inputTokens = globalThis[${JSON.stringify(captureKey)}].record(request.knobs.serviceTier);
                    yield { type: "text-delta", delta: "ok" };
                    yield {
                      type: "finish",
                      result: {
                        assistant: {
                          role: "assistant",
                          content: [{ type: "text", text: "ok" }],
                        },
                        usage: { inputTokens, outputTokens: 1, totalTokens: inputTokens + 1 },
                        finishReason: "stop",
                      },
                    };
                  },
                },
              };
            },
          },
        },
      };
    }\n`,
  );

  const installer = createEmbeddedAcpProviderHost(spiritDataDir);
  await installer.extensionManager.installPreparedDirectory({ preparedDirectoryPath: extDir });
  await installer.dispose();

  writeFileSync(
    join(spiritDataDir, "config.json"),
    JSON.stringify({
      schemaVersion: 1,
      providers: [
        {
          id: "tier-probe",
          extensionId: "built-in/tier-probe-provider",
          provider: "tier-probe",
          config: {},
          models: [
            {
              name: "fixture-tier-model",
              serviceTier: "priority",
              profile: {
                capabilities: ["languageModel"],
                serviceTiers: [
                  { id: "default" },
                  { id: "flex" },
                  { id: "priority", maxInputTokens: 278528 },
                ],
              },
            },
          ],
        },
      ],
      activeModel: { providerId: "tier-probe", name: "fixture-tier-model" },
    }),
  );

  let result: Awaited<ReturnType<typeof createAcpRuntime>> | undefined;
  try {
    result = await createAcpRuntime({ workspaceRoot, spiritDataDir }, () => {});
    for (const text of ["first", "second", "third"]) {
      const turn = await result.runtime.submitUserTurn(text);
      assert.equal(turn.kind, "completed");
    }
    assert.deepEqual(requestTiers, ["priority", "default", "priority"]);
  } finally {
    delete (globalThis as Record<string, unknown>)[captureKey];
    await result?.dispose();
    rmSync(spiritDataDir, { recursive: true, force: true });
    rmSync(workspaceRoot, { recursive: true, force: true });
    rmSync(extDir, { recursive: true, force: true });
  }
});

test("ACP runtime injects nested AGENTS.md reminder on read_file without re-injecting root AGENTS.md", async () => {
  const spiritDataDir = realpathSync(mkdtempSync(join(tmpdir(), "an-")));
  const workspaceRoot = realpathSync(mkdtempSync(join(tmpdir(), "acp-na-ws-")));
  const rootAgents = join(workspaceRoot, "AGENTS.md");
  const pkgAgents = join(workspaceRoot, "packages", "core", "AGENTS.md");
  const targetFile = join(workspaceRoot, "packages", "core", "index.ts");
  mkdirSync(join(workspaceRoot, "packages", "core"), { recursive: true });
  writeFileSync(rootAgents, "# Root Rules\n");
  writeFileSync(pkgAgents, "# Core Package Rules\n");
  writeFileSync(targetFile, "export const ok = true;\n");
  writeFileSync(
    join(spiritDataDir, "config.json"),
    JSON.stringify({
      schemaVersion: 1,
      providers: [
        {
          id: "local-fixture",
          extensionId: "built-in/custom",
          provider: "custom",
          config: { protocol: "chat-completions", baseUrl: "http://127.0.0.1:1/v1" },
          credentials: { apiKey: { value: "fixture-key" } },
          models: [{ name: "fixture-model" }],
        },
      ],
      activeModel: { providerId: "local-fixture", name: "fixture-model" },
    }),
  );

  const requestBodies: Array<{ messages: Array<{ role: string; content?: unknown }> }> = [];
  let callIndex = 0;
  setLlmFetchTransportOverrideForTests(async (_input, init) => {
    requestBodies.push(
      JSON.parse(String(init?.body)) as { messages: Array<{ role: string; content?: unknown }> },
    );
    const step = callIndex++;
    if (step === 0) {
      return chatSseResponse(
        {
          content: null,
          tool_calls: [
            {
              id: "call_acp_read",
              type: "function",
              function: {
                name: "execute",
                arguments: JSON.stringify({
                  code: 'return await tools.read_file({ path: "packages/core/index.ts" });',
                }),
              },
            },
          ],
        },
        "tool_calls",
      );
    }
    return chatSseResponse({ content: "done" }, "stop");
  });

  let result: Awaited<ReturnType<typeof createAcpRuntime>> | undefined;
  try {
    result = await createAcpRuntime({ workspaceRoot, spiritDataDir }, () => {});
    const turn = await result.runtime.submitUserTurn("read core");
    assert.equal(turn.kind, "completed");
    const toolMsg = requestBodies[1]!.messages.find((msg) => msg.role === "tool");
    assert.ok(toolMsg);
    const text = String(toolMsg.content);
    assert.ok(text.includes("<nested_agents>"));
    assert.ok(text.includes(pkgAgents));
    assert.ok(!text.includes(rootAgents));
  } finally {
    await result?.dispose();
    setLlmFetchTransportOverrideForTests(undefined);
    rmSync(spiritDataDir, { recursive: true, force: true });
    rmSync(workspaceRoot, { recursive: true, force: true });
  }
});
