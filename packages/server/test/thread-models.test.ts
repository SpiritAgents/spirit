import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { llmMessageTextContent } from "@spiritagent/agent-core";
import { SPIRIT_CONFIG_SCHEMA_VERSION } from "@spiritagent/config";
import type { ExtensionSpiritConfigFile } from "@spiritagent/config/provider-config";
import {
  computeCredentialFingerprint,
  computeInstanceConfigHash,
} from "@spiritagent/provider-host";

import { closeSessionStore, openSessionStore } from "@spiritagent/sessions/store/session-store";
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
            description: "Synthetic provider for subagent profile tests.",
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
                return {
                  name, capabilities: ["languageModel", "video"], contextLength: 64000,
                  effort: { values: ["low", "high"] },
                  thinking: { switchable: true, blockedEfforts: ["high"] },
                  serviceTiers: [{ id: "standard" }, {id: "fast"}],
                  modes: ["brief", "detailed"],
                };
              }
              if (name === "dynamic-image") {
                return { name, capabilities: ["imageGeneration"] };
              }
              return undefined;
            },
            chat: {
              async *streamTurn(req) {
                const text = "ok:" + req.model.name + ":" + JSON.stringify(req.knobs);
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

describe("thread model catalog and binding", () => {
  it("discovers ready instances, validates the selected profile and preserves thread overrides across resume", async () => {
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
            { name: "manual::with-separator", profile: { capabilities: ["languageModel"] } },
          ],
          modelPreferences: {
            "dynamic-chat": { effort: "high", thinkingEnabled: true, mode: "brief" },
            "overridden-to-image": { profile: { capabilities: ["imageGeneration"] } },
          },
        },
        {
          id: "stale-inst",
          extensionId: "built-in/dynamic-subagent-ext",
          provider: "dynamic",
          config: {},
          credentials: { apiKey: { value: "new-secret-v2" } },
          manualModels: [{ name: "current-manual" }],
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
    cleanups.push(
      () => closeSessionStore(dataDir),
      () => manager.shutdown(),
    );

    const providerRuntime = manager["providerRuntime"];
    const extDir = await writeDynamicProviderExtension(srcDir);
    await providerRuntime.registry.extensionManager.installPreparedDirectory({
      preparedDirectoryPath: extDir,
    });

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

    // The saved catalog predates credential rotation.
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

    await providerRuntime.registry.getInstance(config, "live-inst");

    const host = manager.extensionHostBridge.createHostProxy("fixture");
    const catalog = await host.models!.list();
    expect(catalog.map((entry) => entry.id).sort()).toEqual(
      [
        "live-inst::dynamic-chat",
        "live-inst::dynamic-image",
        "live-inst::manual-chat",
        "live-inst::manual::with-separator",
        "live-inst::overridden-to-image",
        "live-inst::unknown-model",
        "live-inst::valid-catalog-chat",
        "stale-inst::current-manual",
      ].sort(),
    );
    expect(catalog.find((entry) => entry.id === "live-inst::dynamic-chat")).toMatchObject({
      profile: { contextLength: 64000, capabilities: ["languageModel", "video"] },
      preferences: { effort: "high", thinkingEnabled: true, mode: "brief" },
    });
    const parent = await manager.createSession({ workspaceRoot, hostKind: "desktop" });
    const request = { kind: "user" as const, message: "Start", title: "Model check" };
    for (const model of [
      "live-inst::manual-chat",
      "live-inst::manual::with-separator",
      "live-inst::unknown-model",
      "live-inst::valid-catalog-chat",
    ]) {
      const child = await manager.createThread(parent.sessionId, model, { ...request, model });
      expect(manager.getSession(child.sessionId)?.model).toBe(model.slice("live-inst::".length));
    }
    for (const model of [
      "live-inst::dynamic-image",
      "live-inst::overridden-to-image",
      "stale-inst::stale-archive-chat",
      "disabled-inst::disabled-chat",
      "no-creds-inst::unauth-chat",
      "dynamic-chat",
    ])
      await assert.rejects(
        manager.createThread(parent.sessionId, model, { ...request, model }),
        /model|thread/iu,
      );

    await assert.rejects(
      manager.createThread(parent.sessionId, "bad", { ...request, effort: "medium" }),
      /effort/i,
    );
    await assert.rejects(
      manager.createThread(parent.sessionId, "bad", { ...request, thinking: false }),
      /thinking/i,
    );
    await assert.rejects(
      manager.createThread(parent.sessionId, "bad", { ...request, service_tier: "unknown" }),
      /tier/i,
    );
    await assert.rejects(
      manager.createThread(parent.sessionId, "bad", { ...request, mode: "unknown" }),
      /mode/i,
    );
    await assert.rejects(
      manager.createThread(parent.sessionId, "bad", { ...request, generation_options: {} }),
      /generation_options/,
    );
    const child = await manager.createThread(parent.sessionId, "valid", {
      ...request,
      effort: "low",
      thinking: false,
      service_tier: "fast",
      mode: "detailed",
    });
    const stored = openSessionStore(dataDir);
    const options = {
      effort: "low",
      thinkingEnabled: false,
      serviceTier: "fast",
      mode: "detailed",
    };
    const reply = (sessionId: string) => {
      const prefix = "ok:dynamic-chat:";
      const message = stored
        .readArchive(sessionId)
        .llmHistory.slice()
        .reverse()
        .find((item) => item.role === "assistant");
      const text = message && llmMessageTextContent(message.content);
      return text?.startsWith(prefix) ? JSON.parse(text.slice(prefix.length)) : undefined;
    };
    const knobs = { effort: "low", thinking: false, serviceTier: "fast", mode: "detailed" };
    await expect.poll(() => reply(child.sessionId)).toMatchObject(knobs);
    expect(stored.getSession(child.sessionId)?.modelRef).toMatchObject({ options });
    const nested = await manager.createThread(child.sessionId, "inherit", request);
    await expect.poll(() => reply(nested.sessionId)).toMatchObject(knobs);
    await manager.closeSession(child.sessionId);
    await manager.resumeSession(child.sessionId, workspaceRoot, "desktop");
    await manager.replaceConfig(
      child.sessionId,
      { providerId: "live-inst", name: "manual-chat" },
      true,
    );
    expect(stored.getSession(child.sessionId)?.modelRef).toMatchObject({
      name: "dynamic-chat",
      options,
    });
    await manager.sendMessage(parent.sessionId, child.sessionId, "Continue", { mode: "brief" });
    await expect
      .poll(() => stored.getSession(child.sessionId)?.modelRef?.options)
      .toEqual({ ...options, mode: "brief" });
    await expect.poll(() => reply(child.sessionId)).toMatchObject({ ...knobs, mode: "brief" });
    expect(
      (await host.models!.list()).find((item) => item.id === "live-inst::dynamic-chat")
        ?.preferences,
    ).toEqual({ effort: "high", thinkingEnabled: true, mode: "brief" });
  });
});
