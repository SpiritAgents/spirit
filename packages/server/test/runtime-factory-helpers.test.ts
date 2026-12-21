import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "vitest";

import type { ExtensionSpiritConfigFile } from "@spiritagent/config/provider-config";
import type { HostExtensionManager } from "@spiritagent/extensions";
import type { ProviderMessage } from "@spiritagent/provider";

import { DaemonExtensionRuntime } from "../src/extension-runtime.js";
import {
  createHostProviderAssetsAccessor,
  DaemonProviderRuntime,
} from "../src/provider-runtime.js";
import {
  createRuntimeHookRunner,
  resolveRuntimeAttribution,
} from "../src/runtime-factory/instructions-assembly.js";
import {
  createRuntimeMediaGenerators,
  type MediaGeneratorProviderRuntime,
} from "../src/runtime-factory/media-generators.js";
import { allowMessageAssets } from "../src/runtime-factory/provider-binding.js";

const tempCleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  for (const cleanup of tempCleanups.splice(0).reverse()) {
    await cleanup();
  }
});

describe("runtime-factory extracted helpers", () => {
  it("allowMessageAssets rewrites absolute file assets and releases handles cleanly", () => {
    const allowed: string[] = [];
    let released = 0;

    const messages: ProviderMessage[] = [
      {
        role: "user",
        content: [
          { type: "text", text: "inspect" },
          { type: "image", asset: { id: "/abs/image.png", mimeType: "image/png" } },
          { type: "image", asset: { id: "relative/image.png" } },
        ],
      },
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "tc-1",
            toolName: "read_file",
            output: [{ type: "image", asset: { id: "/abs/tool-img.jpg" } }],
          },
        ],
      },
    ];

    const bound = allowMessageAssets(messages, (input) => {
      allowed.push(input.filePath);
      return {
        id: `scoped://${allowed.length}`,
        release: () => {
          released += 1;
        },
      };
    });

    assert.deepEqual(allowed, ["/abs/image.png", "/abs/tool-img.jpg"]);
    const userMsg = bound.messages[0];
    assert.equal(userMsg?.role, "user");
    if (userMsg?.role === "user") {
      const part1 = userMsg.content[1];
      const part2 = userMsg.content[2];
      assert.equal(part1?.type === "image" ? part1.asset?.id : undefined, "scoped://1");
      assert.equal(part2?.type === "image" ? part2.asset?.id : undefined, "relative/image.png");
    }
    const toolMsg = bound.messages[1];
    assert.equal(toolMsg?.role, "tool");
    if (toolMsg?.role === "tool") {
      const out = toolMsg.content[0]?.output;
      assert.ok(Array.isArray(out));
      const outPart = out[0];
      assert.equal(outPart?.type === "image" ? outPart.asset?.id : undefined, "scoped://2");
    }

    assert.equal(released, 0);
    bound.release();
    assert.equal(released, 2);
  });

  it("allowMessageAssets uses copy-on-write and returns original references on text-only turns", () => {
    let allowCalls = 0;
    const messages: ProviderMessage[] = [
      { role: "user", content: [{ type: "text", text: "hello" }] },
      { role: "assistant", content: [{ type: "text", text: "world" }] },
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "tc-1",
            toolName: "read_file",
            output: [{ type: "text", text: "file contents" }],
          },
        ],
      },
    ];

    const bound = allowMessageAssets(messages, () => {
      allowCalls += 1;
      return { id: "unexpected", release: () => {} };
    });

    assert.equal(allowCalls, 0);
    assert.equal(bound.messages, messages);
    bound.release();
  });

  it("createHostProviderAssetsAccessor caches root realpaths while still rejecting newly-created symlink escapes", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "spirit-asset-cache-"));
    tempCleanups.push(() => rm(root, { recursive: true, force: true }));
    const dataDir = path.join(root, "data");
    const outsideFile = path.join(root, "secret.txt");
    await mkdir(path.join(dataDir, "attachments"), { recursive: true });
    await writeFile(outsideFile, "top-secret", "utf8");
    const validFile = path.join(dataDir, "attachments", "ok.png");
    await writeFile(validFile, Buffer.from([1, 2, 3]));

    const assets = createHostProviderAssetsAccessor(dataDir);
    // Warm the root realpath cache.
    await assets.validateRpcAssetRef(validFile);
    await assets.validateRpcAssetRef(validFile);

    // Symlink placed inside attachments pointing outside dataDir must still be rejected.
    const escapeLink = path.join(dataDir, "attachments", "escape.png");
    await symlink(outsideFile, escapeLink);
    await assert.rejects(() => assets.validateRpcAssetRef(escapeLink), /escapes allowed/u);

    // A managed root created later (after an earlier non-existent lookup) must resolve cleanly.
    const laterDir = path.join(dataDir, "generated-images");
    const laterFile = path.join(laterDir, "gen.png");
    await assert.rejects(() => assets.validateRpcAssetRef(laterFile));
    await mkdir(laterDir, { recursive: true });
    await writeFile(laterFile, Buffer.from([4, 5, 6]));
    await assets.validateRpcAssetRef(laterFile);
  });

  it("createRuntimeHookRunner caches extension hook assembly across triggers and invalidates on stateRevision bump", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "spirit-hook-cache-"));
    tempCleanups.push(() => rm(root, { recursive: true, force: true }));
    const dataDir = path.join(root, "data");
    await mkdir(dataDir, { recursive: true });

    const extRuntime = new DaemonExtensionRuntime({ spiritDataDir: dataDir });
    const providerRuntime = new DaemonProviderRuntime({
      spiritDataDir: dataDir,
      extensionRuntime: extRuntime,
    });
    tempCleanups.push(async () => {
      await providerRuntime.dispose();
      await extRuntime.dispose();
    });

    let listCalls = 0;
    const mockManager = {
      list: async () => {
        listCalls += 1;
        return [];
      },
    } as unknown as HostExtensionManager;

    // Settled config file and extension-state dir so hook cache signature is settled beyond the 25ms racy-stat window.
    const cfgPath = path.join(dataDir, "config.json");
    await writeFile(cfgPath, JSON.stringify({ schemaVersion: 1, providers: [] }), "utf8");
    const past = new Date(Date.now() - 5_000);
    await utimes(cfgPath, past, past);
    await utimes(path.join(dataDir, "extensions", "extension-state"), past, past).catch(() => {});

    const runner = createRuntimeHookRunner({
      spiritDataDir: dataDir,
      workspaceRoot: root,
      allowWorkspaceHooks: false,
      log: () => {},
      extensionManager: mockManager,
      providerRuntime,
    });

    const payload = {
      sessionId: "s-1",
      conversationPath: null,
      workspaceRoot: root,
      model: "test-model",
      toolName: "read_file",
      toolInput: {},
      toolCallId: "tc-1",
    };

    await runner.runPreToolUse(payload);
    await runner.runPreToolUse(payload);
    await runner.runPostToolUse({
      ...payload,
      toolOutput: "ok",
      durationMs: 1,
      failed: false,
    });
    assert.equal(listCalls, 1);

    providerRuntime.bumpStateRevision();
    await runner.runPreToolUse(payload);
    assert.equal(listCalls, 2);

    // Extension secret changes and extension reloads automatically bump stateRevision and invalidate hook cache.
    const secrets = new Map<string, string>();
    const customExtRuntime = new DaemonExtensionRuntime({
      spiritDataDir: dataDir,
      stateStore: {
        loadSettings: async () => ({}),
        saveSettings: async () => {},
        loadSecret: async (extId, key) => secrets.get(`${extId}:${key}`),
        saveSecret: async (extId, key, value) => {
          secrets.set(`${extId}:${key}`, value);
        },
        deleteSecret: async (extId, key) => {
          secrets.delete(`${extId}:${key}`);
        },
      },
    });
    const customProviderRuntime = new DaemonProviderRuntime({
      spiritDataDir: dataDir,
      extensionRuntime: customExtRuntime,
    });
    tempCleanups.push(async () => {
      await customProviderRuntime.dispose();
      await customExtRuntime.dispose();
    });

    let customListCalls = 0;
    const customRunner = createRuntimeHookRunner({
      spiritDataDir: dataDir,
      workspaceRoot: root,
      allowWorkspaceHooks: false,
      log: () => {},
      extensionManager: {
        list: async () => {
          customListCalls += 1;
          return [];
        },
      } as unknown as HostExtensionManager,
      extensionStateStore: customExtRuntime.stateStore,
      providerRuntime: customProviderRuntime,
    });

    await customRunner.runPreToolUse(payload);
    await customRunner.runPreToolUse(payload);
    assert.equal(customListCalls, 1);

    await customExtRuntime.stateStore.saveSecret!("ext-a", "api_key", "secret-1");
    await customRunner.runPreToolUse(payload);
    assert.equal(customListCalls, 2);

    customExtRuntime.notifyStateChanged();
    await customRunner.runPreToolUse(payload);
    assert.equal(customListCalls, 3);
  });

  it("createRuntimeMediaGenerators throws when models are unconfigured and releases reference assets", async () => {
    let released = 0;
    let config: ExtensionSpiritConfigFile = { schemaVersion: 1, providers: [] };

    const runtime: MediaGeneratorProviderRuntime = {
      readExtensionConfigOrEmpty: async () => config,
      registry: {
        generateImage: (async () => ({
          images: [{ asset: { id: "img-out-1", mimeType: "image/png" } }],
        })) as unknown as MediaGeneratorProviderRuntime["registry"]["generateImage"],
        generateVideo: (async () => ({
          videos: [],
        })) as unknown as MediaGeneratorProviderRuntime["registry"]["generateVideo"],
      },
      assets: {
        allowRequestAsset: () => ({
          id: "ref-handle-1",
          release: () => {
            released += 1;
          },
        }),
      },
    };

    const generators = createRuntimeMediaGenerators(runtime);
    await assert.rejects(
      generators.generateImage({ prompt: "draw a square", size: "1024x1024" }),
      /No image generation model configured/,
    );
    await assert.rejects(
      generators.generateVideo({ prompt: "animate a square" }),
      /No video generation model configured/,
    );

    config = {
      schemaVersion: 1,
      providers: [],
      imageGenerationModel: { providerId: "inst-1", name: "img-model" },
      videoGenerationModel: { providerId: "inst-1", name: "vid-model" },
    };

    const imgOutput = await generators.generateImage({
      prompt: "draw a square",
      size: "1024x1024",
      referenceImages: [{ path: "/abs/ref.png", mediaType: "image/png" }],
    });
    assert.equal(released, 1);
    assert.match(imgOutput.summaryText ?? "", /\[generated image\]/);
    assert.match(imgOutput.summaryText ?? "", /model: img-model/);

    const vidOutput = await generators.generateVideo({ prompt: "animate" });
    assert.equal(vidOutput.summaryText, "No videos were generated.");
  });

  it("resolveRuntimeAttribution respects dream-collector and host kind defaults", () => {
    const emptyConfig: ExtensionSpiritConfigFile = { schemaVersion: 1, providers: [] };
    assert.equal(
      resolveRuntimeAttribution(emptyConfig, { isDreamCollector: true, hostKind: "desktop" }),
      undefined,
    );
    assert.deepEqual(
      resolveRuntimeAttribution(emptyConfig, { isDreamCollector: false, hostKind: "desktop" }),
      { commitEnabled: true, prEnabled: true },
    );
    assert.deepEqual(
      resolveRuntimeAttribution(emptyConfig, { isDreamCollector: false, hostKind: "cli" }),
      { commitEnabled: false, prEnabled: false },
    );
  });
});
