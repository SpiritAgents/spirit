import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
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

const tempCleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  for (const cleanup of tempCleanups.splice(0).reverse()) {
    await cleanup();
  }
});

describe("runtime-factory extracted helpers", () => {
  it("keeps historical bytes scoped to a request and reports missing legacy files in place", async () => {
    const spiritDataDir = await mkdtemp(path.join(tmpdir(), "media-"));
    tempCleanups.push(() => rm(spiritDataDir, { recursive: true, force: true }));
    const assets = createHostProviderAssetsAccessor(spiritDataDir);
    const id = path.join(spiritDataDir, "source.png");
    const bytes = Buffer.from("iVBORw0KGgo=", "base64");
    await writeFile(id, bytes);
    const messages: ProviderMessage[] = [
      { role: "user", content: [{ type: "image", asset: { id, mimeType: "image/png" } }] },
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "call",
            toolName: "read_file",
            output: [{ type: "image", asset: { id: id + ".missing" } }],
          },
        ],
      },
    ];
    const bound = await allowMessageAssets(messages, { assets, spiritDataDir });
    await writeFile(id, "replaced");
    const user = bound.messages[0]!;
    assert(user.role === "user" && user.content[0]?.type === "image");
    const ref = user.content[0].asset!;
    assert.deepEqual(Buffer.from((await assets.read(ref)).bytes), bytes);
    const tool = bound.messages[1]!;
    assert(tool.role === "tool" && Array.isArray(tool.content[0]?.output));
    assert.equal(tool.content[0].output[0]?.type, "text");
    bound.release();
    await assert.rejects(assets.read(ref), /expired/u);
    const missing = await allowMessageAssets(messages, { assets, spiritDataDir });
    const message = missing.messages[0];
    assert(message?.role === "user" && message.content[0]?.type === "text");
    missing.release();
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

  it("preserves audio, video and document bytes independently of their originals", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "spirit-attachments-"));
    tempCleanups.push(() => rm(root, { recursive: true, force: true }));
    const sessionId = randomUUID();
    openSessionStore(root).createSession({ id: sessionId, workspaceRoot: root });
    tempCleanups.push(() => closeSessionStore(root));
    const { persistUserMedia } = historyMedia(
      root,
      sessionId,
      createHostProviderAssetsAccessor(root),
      root,
    );
    for (const [kind, name, bytes] of [
      ["audio", "clip.mp3", Buffer.from("ID3audio")],
      [
        "video",
        "sample.mp4",
        Buffer.from("000000186674797069736f6d0000020069736f6d6d703432", "hex"),
      ],
      ["document", "paper.pdf", Buffer.from("%PDF-1.7")],
    ] as const) {
      const file = path.join(root, name);
      await writeFile(file, bytes);
      const snapshot = await persistUserMedia(file, kind);
      await rm(file);
      assert.deepEqual(await readFile(snapshot), bytes);
    }
  });

  it("allowMessageAssets uses copy-on-write and returns original references on text-only turns", async () => {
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

    const bound = await allowMessageAssets(messages, {
      assets: createHostProviderAssetsAccessor("/data"),
      spiritDataDir: "/data",
    });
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
