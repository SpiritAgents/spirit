import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "vitest";

import { SPIRIT_CONFIG_SCHEMA_VERSION } from "@spiritagent/config";
import type { ExtensionSpiritConfigFile } from "@spiritagent/config/provider-config";
import {
  computeCredentialFingerprint,
  computeInstanceConfigHash,
} from "@spiritagent/provider-host";

import { resolveProviderSessionBinding } from "../src/runtime-factory/provider-binding.js";
import { SessionManager } from "../src/session-manager.js";

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) {
    await cleanup();
  }
});

async function writeDynamicProviderExtension(srcDir: string): Promise<string> {
  const extDir = path.join(srcDir, "dynamic-subagent-ext");
  await mkdir(path.join(extDir, ".spirit"), { recursive: true });
  await writeFile(
    path.join(extDir, "package.json"),
    JSON.stringify({ name: "dynamic-subagent-ext", version: "1.0.0", main: "index.mjs" }),
  );
  await writeFile(
    path.join(extDir, "icon.svg"),
    `<svg xmlns="http://www.w3.org/2000/svg"></svg>\n`,
  );
  await writeFile(
    path.join(extDir, ".spirit", "extension.json"),
    JSON.stringify({
      schemaVersion: 1,
      sourceId: "built-in",
      name: "dynamic-subagent-ext",
      version: "1.0.0",
      displayName: { message: "metadata.displayName" },
      description: { message: "metadata.description" },
      keywords: [{ message: "metadata.keyword" }],
      defaultLocale: "en-US",
      messages: {
        "en-US": {
          metadata: {
            displayName: "Dynamic Subagent Provider",
            description: "Synthetic provider for F08 subagent profile tests.",
            keyword: "provider",
          },
          provider: {
            displayName: "Dynamic Provider",
          },
        },
      },
      manifest: {
        supportedHosts: ["cli", "desktop"],
        requestedCapabilities: ["provider"],
        contributes: {
          providers: [
            {
              id: "dynamic",
              displayName: { message: "provider.displayName" },
              icon: { type: "file", path: "icon.svg" },
              capabilities: ["chat"],
              models: { catalog: true, manual: true },
              credentialSlots: [{ key: "apiKey", required: true }],
              connectForm: { fields: [] },
            },
          ],
        },
      },
    }),
  );
  await writeFile(
    path.join(extDir, "index.mjs"),
    `
export function activate() {
  return {
    providers: {
      dynamic: {
        createInstance() {
          return {
            describeModel(name) {
              if (name === "dynamic-chat") {
                return { name, capabilities: ["languageModel"], contextLength: 64000 };
              }
              if (name === "dynamic-image") {
                return { name, capabilities: ["imageGeneration"] };
              }
              return undefined;
            },
            chat: {
              async *streamTurn(req) {
                const text = "ok:" + req.model.name;
                yield { type: "text-delta", delta: text };
                yield {
                  type: "finish",
                  result: {
                    assistant: {
                      role: "assistant",
                      content: [{ type: "text", text }],
                    },
                    finishReason: "stop",
                    usage: { inputTokens: 1, outputTokens: 1 },
                  },
                };
              },
            },
          };
        },
      },
    },
  };
}
`,
  );
  return extDir;
}

describe("F08 subagent model selector resolution parity", () => {
  it("matches subagent option listing and delegation acceptance across describeModel, stale archives, manual overrides, non-language models, and disabled/uncredentialed instances", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "f8-"));
    const dataDir = path.join(root, "d");
    const workspaceRoot = path.join(root, "w");
    const srcDir = path.join(root, "e");
    await mkdir(dataDir, { recursive: true });
    await mkdir(workspaceRoot, { recursive: true });
    await mkdir(srcDir, { recursive: true });
    cleanups.push(() => rm(root, { recursive: true, force: true }));

    const config: ExtensionSpiritConfigFile = {
      schemaVersion: SPIRIT_CONFIG_SCHEMA_VERSION,
      providers: [
        {
          id: "live-inst",
          extensionId: "built-in/dynamic-subagent-ext",
          provider: "dynamic",
          config: {},
          credentials: { apiKey: { value: "live-secret-v1" } },
          manualModels: [
            { name: "dynamic-chat" },
            { name: "dynamic-image" },
            { name: "manual-chat", profile: { capabilities: ["languageModel"] } },
            { name: "unknown-model" },
          ],
          modelPreferences: {
            "overridden-to-image": { profile: { capabilities: ["imageGeneration"] } },
          },
        },
        {
          id: "stale-inst",
          extensionId: "built-in/dynamic-subagent-ext",
          provider: "dynamic",
          config: {},
          credentials: { apiKey: { value: "new-secret-v2" } },
          manualModels: [{ name: "stale-archive-chat" }],
        },
        {
          id: "disabled-inst",
          extensionId: "built-in/dynamic-subagent-ext",
          provider: "dynamic",
          enabled: false,
          config: {},
          credentials: { apiKey: { value: "disabled-secret" } },
          manualModels: [{ name: "disabled-chat", profile: { capabilities: ["languageModel"] } }],
        },
        {
          id: "no-creds-inst",
          extensionId: "built-in/dynamic-subagent-ext",
          provider: "dynamic",
          config: {},
          manualModels: [{ name: "unauth-chat", profile: { capabilities: ["languageModel"] } }],
        },
      ],
      activeModel: { providerId: "live-inst", name: "dynamic-chat" },
    };
    await writeFile(path.join(dataDir, "config.json"), JSON.stringify(config));

    const manager = new SessionManager(dataDir, {
      broadcastRuntimeEvent: () => {},
      broadcastSubagentEvents: () => {},
      broadcastTurnFinished: () => {},
      broadcastSnapshot: () => {},
      broadcastTrustRequest: () => {},
      broadcastFileChange: () => {},
    });
    cleanups.push(() => manager.shutdown());

    const providerRuntime = (manager as any).providerRuntime;
    const extDir = await writeDynamicProviderExtension(srcDir);
    await providerRuntime.registry.extensionManager.installPreparedDirectory({
      preparedDirectoryPath: extDir,
    });

    // Write valid fingerprinted archive for live-inst (includes valid-catalog-chat & overridden-to-image).
    await providerRuntime.registry.archive.write({
      instanceId: "live-inst",
      extensionId: "built-in/dynamic-subagent-ext",
      provider: "dynamic",
      fetchedAtUnixMs: Date.now(),
      credentialFingerprint: computeCredentialFingerprint({ apiKey: "live-secret-v1" }),
      configHash: computeInstanceConfigHash(config.providers[0]!),
      ttlMs: 300_000,
      models: [
        { name: "valid-catalog-chat", capabilities: ["languageModel"] },
        { name: "overridden-to-image", capabilities: ["languageModel"] },
      ],
    });

    // Write STALE archive for stale-inst using OLD credential fingerprint (must be ignored!).
    await providerRuntime.registry.archive.write({
      instanceId: "stale-inst",
      extensionId: "built-in/dynamic-subagent-ext",
      provider: "dynamic",
      fetchedAtUnixMs: Date.now(),
      credentialFingerprint: computeCredentialFingerprint({ apiKey: "old-secret-v1" }),
      configHash: computeInstanceConfigHash(config.providers[1]!),
      ttlMs: 300_000,
      models: [{ name: "stale-archive-chat", capabilities: ["languageModel"] }],
    });

    // Activate live-inst (as happens during main session turns) so describeModel is active.
    await providerRuntime.registry.getInstance(config, "live-inst");

    // 1) Option list via resolveProviderSessionBinding (initial + refreshSubagentSelectors)
    const binding = await resolveProviderSessionBinding({
      sessionId: "parent-binding",
      providerRuntime,
      getLatestInputTokens: () => undefined,
    });
    const expectedSelectors = [
      "live-inst::dynamic-chat",
      "live-inst::manual-chat",
      "live-inst::valid-catalog-chat",
    ];
    assert.deepEqual(binding.getSubagentSelectors(), expectedSelectors);

    await binding.refreshSubagentSelectors(config);
    assert.deepEqual(binding.getSubagentSelectors(), expectedSelectors);

    // 2) Delegation acceptance via SessionManager.delegateSubagentTurn must match option list exactly
    const parent = await manager.createSession({ workspaceRoot, hostKind: "desktop" });
    const allCandidates = [
      "live-inst::dynamic-chat",
      "live-inst::dynamic-image",
      "live-inst::valid-catalog-chat",
      "live-inst::overridden-to-image",
      "live-inst::manual-chat",
      "live-inst::unknown-model",
      "stale-inst::stale-archive-chat",
      "disabled-inst::disabled-chat",
      "no-creds-inst::unauth-chat",
    ];

    const acceptedByDelegation: string[] = [];
    for (const [index, selector] of allCandidates.entries()) {
      try {
        await manager.delegateSubagentTurn(parent.sessionId, {
          prompt: `Test selector ${selector}`,
          model: selector,
          parentToolCallId: `call-f08-${index}`,
          context: {
            taskId: `task-f08-${index}`,
            signal: new AbortController().signal,
            update: async () => {},
            writeOutput: async () => {},
          },
        });
        acceptedByDelegation.push(selector);
      } catch (error) {
        assert.match(String(error), /Invalid subagent model selector/);
      }
    }

    assert.deepEqual(acceptedByDelegation.sort(), binding.getSubagentSelectors());
  });
});
