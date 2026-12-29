import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, symlink, utimes, writeFile } from "node:fs/promises";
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
import { allowMessageAssets } from "../src/runtime-factory/provider-binding.js";
import { historyMedia } from "../src/runtime-factory/history-media.js";
import { openSessionStore, closeSessionStore } from "@spiritagent/sessions/store/session-store";
import { randomUUID } from "node:crypto";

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

  it("stores tool images by signature and refuses formats models reject", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "spirit-tool-image-"));
    tempCleanups.push(() => rm(root, { recursive: true, force: true }));
    const assets = createHostProviderAssetsAccessor(root);
    const sessionId = randomUUID();
    openSessionStore(root).createSession({ id: sessionId, workspaceRoot: root });
    tempCleanups.push(() => closeSessionStore(root));
    const { persistToolOutputImage } = historyMedia(root, sessionId, assets, root);
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
    const saved = await persistToolOutputImage(jpeg.toString("base64"));
    assert.ok(saved);
    assert.equal(path.extname(saved), ".jpg");
    assert.deepEqual(await readFile(saved), jpeg);
    assert.equal(await persistToolOutputImage(Buffer.from("<svg/>").toString("base64")), undefined);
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
    await assets.read({ id: validFile });
    await assets.read({ id: validFile });

    // Symlink placed inside attachments pointing outside dataDir must still be rejected.
    const escapeLink = path.join(dataDir, "attachments", "escape.png");
    await symlink(outsideFile, escapeLink);
    await assert.rejects(() => assets.read({ id: escapeLink }), /escapes allowed/u);

    // A managed root created later (after an earlier non-existent lookup) must resolve cleanly.
    const laterDir = path.join(dataDir, "generated-images");
    const laterFile = path.join(laterDir, "gen.png");
    await assert.rejects(() => assets.read({ id: laterFile }));
    await mkdir(laterDir, { recursive: true });
    await writeFile(laterFile, Buffer.from([4, 5, 6]));
    await assets.read({ id: laterFile });
  });

  it("rejects redirected generation roots and linked artifacts", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "spirit-asset-links-"));
    tempCleanups.push(() => rm(root, { recursive: true, force: true }));
    const data = path.join(root, "data");
    const images = path.join(data, "generated-images");
    const video = path.join(data, "generated-videos");
    const outside = path.join(root, "outside");
    await mkdir(outside);
    const assets = createHostProviderAssetsAccessor(data);
    const image = await assets.save(Uint8Array.of(1), "image/png");
    const linked = path.join(images, "linked.png");
    await symlink(image.id, linked);
    await assert.rejects(
      assets.resolveGeneratedAsset(linked, "image"),
      /Expected a generated file/u,
    );
    await symlink(outside, video, "dir");
    await assert.rejects(assets.save(Uint8Array.of(2), "video/mp4"), /managed root/u);
    await rm(images, { recursive: true });
    await symlink(outside, images, "dir");
    await assert.rejects(assets.save(Uint8Array.of(3), "image/png"), /managed root/u);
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
