import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "vitest";

import { setKeyringStoreForTests, type KeyringStore } from "@spiritagent/config/credentials";
import {
  PROVIDER_KEYRING_SERVICE,
  providerUnifiedSlotAccount,
} from "@spiritagent/config/provider-credentials";
import { createHostExtensionManager } from "@spiritagent/extensions";
import { ProviderModelArchive } from "@spiritagent/provider-host";

import { AuthState } from "../src/auth/auth-state.js";
import {
  canCreateSessionAsync,
  createInitialAuthStateAsync,
  hasResolvableCredentialsAsync,
} from "../src/auth/session-auth.js";
import {
  createAcpProviderAssetsAccessor,
  hasResolvableExtensionProviderCredentials,
} from "../src/provider-host.js";
import { createAcpRuntime } from "../src/runtime-factory.js";

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  setKeyringStoreForTests(undefined);
  for (const cleanup of cleanups.splice(0).reverse()) {
    await cleanup();
  }
});

function createMemoryKeyringStore(): KeyringStore {
  const data = new Map<string, string>();
  const key = (service: string, account: string) => `${service}\0${account}`;
  return {
    getPassword: (service, account) => data.get(key(service, account)),
    setPassword: (service, account, password) => {
      data.set(key(service, account), password);
    },
    deletePassword: (service, account) => {
      data.delete(key(service, account));
    },
  };
}

async function writeMinimalProviderExtension(dir: string): Promise<void> {
  await mkdir(path.join(dir, ".spirit"), { recursive: true });
  await writeFile(
    path.join(dir, "package.json"),
    JSON.stringify({ name: "acp-studio-provider", version: "1.0.0", main: "index.mjs" }, null, 2),
    "utf8",
  );
  await writeFile(
    path.join(dir, ".spirit", "extension.json"),
    JSON.stringify(
      {
        schemaVersion: 1,
        sourceId: "built-in",
        name: "acp-studio-provider",
        version: "1.0.0",
        displayName: { message: "metadata.displayName" },
        description: { message: "metadata.description" },
        keywords: [{ message: "metadata.keyword" }],
        defaultLocale: "en",
        messages: {
          en: {
            metadata: {
              displayName: "ACP Studio Provider",
              description: "Synthetic ACP provider extension.",
              keyword: "provider",
            },
            provider: {
              displayName: "ACP Studio Engine",
              keyLabel: "Token",
            },
          },
        },
        manifest: {
          supportedHosts: ["cli", "desktop"],
          requestedCapabilities: ["provider"],
          contributes: {
            providers: [
              {
                id: "studio",
                displayName: { message: "provider.displayName" },
                icon: { type: "file", path: "icon.svg" },
                capabilities: ["chat"],
                models: { catalog: false, manual: true },
                credentialSlots: [{ key: "apiKey", required: true }],
                connectForm: {
                  fields: [
                    {
                      key: "apiKey",
                      kind: "secret",
                      target: "credential",
                      label: { message: "provider.keyLabel" },
                      required: true,
                    },
                  ],
                },
              },
            ],
          },
        },
      },
      null,
      2,
    ),
    "utf8",
  );
  await writeFile(
    path.join(dir, "icon.svg"),
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect width="16" height="16"/></svg>',
    "utf8",
  );
  await writeFile(
    path.join(dir, "index.mjs"),
    `
export function activate() {
  return {
    providers: {
      studio: {
        async createInstance(ctx) {
          return {
            chat: {
              async *streamTurn(req) {
                const token = await ctx.credentials.get("apiKey");
                if (!token) {
                  throw new Error("missing credential");
                }
                const systemText = (req.system || []).join("\\n");
                const reply = systemText.includes("ACP Studio Engine")
                  ? "ACP turn ok: " + req.model.name
                  : "Missing display name";
                yield { type: "text-delta", delta: reply };
                yield {
                  type: "finish",
                  result: {
                    assistant: {
                      role: "assistant",
                      content: [{ type: "text", text: reply }],
                    },
                    usage: { inputTokens: 10, outputTokens: 5 },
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
    "utf8",
  );
}

describe("ACP embedded ProviderHostRegistry", () => {
  it("resolves credentials asynchronously, boots embedded registry, runs a turn, and filters subagent selectors", async () => {
    const spiritDataDir = await mkdtemp(path.join(tmpdir(), "acp-ph-"));
    const workspaceRoot = await mkdtemp(path.join(tmpdir(), "acp-ws-"));
    const extSrcDir = await mkdtemp(path.join(tmpdir(), "acp-ext-"));
    cleanups.push(
      () => rm(spiritDataDir, { recursive: true, force: true }),
      () => rm(workspaceRoot, { recursive: true, force: true }),
      () => rm(extSrcDir, { recursive: true, force: true }),
    );

    const fakeExtDir = path.join(extSrcDir, "acp-studio-provider");
    await writeMinimalProviderExtension(fakeExtDir);
    const manager = createHostExtensionManager({ spiritDataDir, hostKind: "cli" });
    await manager.installPreparedDirectory({ preparedDirectoryPath: fakeExtDir });

    await writeFile(
      path.join(spiritDataDir, "config.json"),
      JSON.stringify(
        {
          schemaVersion: 1,
          providers: [
            {
              id: "studio",
              extensionId: "built-in/acp-studio-provider",
              provider: "studio",
              config: {},
              models: [
                {
                  name: "studio-chat",
                  profile: {
                    capabilities: ["languageModel"],
                    applyPatch: true,
                  },
                },
                {
                  name: "studio-unknown",
                },
              ],
            },
          ],
          activeModel: { providerId: "studio", name: "studio-chat" },
        },
        null,
        2,
      ),
      "utf8",
    );

    const store = createMemoryKeyringStore();
    setKeyringStoreForTests(store);

    // Without credential slot stored yet, async auth check returns false.
    assert.equal(await hasResolvableCredentialsAsync(spiritDataDir), false);
    const unauthState = await createInitialAuthStateAsync({ workspaceRoot, spiritDataDir });
    assert.equal(unauthState.isAuthenticated(), false);

    // Store credential under unified provider slot account.
    store.setPassword(
      PROVIDER_KEYRING_SERVICE,
      providerUnifiedSlotAccount("studio", "apiKey"),
      "acp-secret-token",
    );
    assert.equal(await hasResolvableCredentialsAsync(spiritDataDir), true);
    const preAuthState = await createInitialAuthStateAsync({ workspaceRoot, spiritDataDir });
    assert.equal(preAuthState.isAuthenticated(), true);
    assert.equal(await canCreateSessionAsync({ workspaceRoot, spiritDataDir }, preAuthState), true);
    assert.equal(
      await canCreateSessionAsync({ workspaceRoot, spiritDataDir }, new AuthState(false)),
      false,
    );

    // Ensure archive dir is shared with Daemon's layout.
    const archive = new ProviderModelArchive(spiritDataDir);
    assert.equal(archive.archiveDir, path.join(spiritDataDir, "provider-models"));

    const result = await createAcpRuntime({ workspaceRoot, spiritDataDir }, () => {});
    cleanups.push(() => result.dispose());

    const turn = await result.runtime.submitUserTurn("hello acp");
    if (turn.kind !== "completed") {
      assert.fail(`ACP turn failed: ${turn.kind === "failed" ? turn.error : turn.kind}`);
    }
    assert.equal(turn.assistantText, "ACP turn ok: studio-chat");

    // Verify subagent selector description includes known languageModel and excludes unknown-profile model.
    const descriptors = result.toolExecutor.codeModeToolDescriptors();
    const subagentDesc = JSON.stringify(descriptors);
    assert.match(subagentDesc, /studio::studio-chat/);
    assert.doesNotMatch(subagentDesc, /studio::studio-unknown/);
  });

  it("scopes hasResolvableExtensionProviderCredentials strictly to the active instanceId (#8.3)", async () => {
    const spiritDataDir = await mkdtemp(path.join(tmpdir(), "acp-ph-83-"));
    const extSrcDir = await mkdtemp(path.join(tmpdir(), "acp-ext-83-"));
    cleanups.push(
      () => rm(spiritDataDir, { recursive: true, force: true }),
      () => rm(extSrcDir, { recursive: true, force: true }),
    );

    const fakeExtDir = path.join(extSrcDir, "acp-studio-provider");
    await writeMinimalProviderExtension(fakeExtDir);
    const manager = createHostExtensionManager({ spiritDataDir, hostKind: "cli" });
    await manager.installPreparedDirectory({ preparedDirectoryPath: fakeExtDir });

    await writeFile(
      path.join(spiritDataDir, "config.json"),
      JSON.stringify(
        {
          schemaVersion: 1,
          providers: [
            {
              id: "studio-configured",
              extensionId: "built-in/acp-studio-provider",
              provider: "studio",
              config: {},
              models: [{ name: "studio-chat" }],
            },
            {
              id: "studio-missing-key",
              extensionId: "built-in/acp-studio-provider",
              provider: "studio",
              config: {},
              models: [{ name: "studio-chat" }],
            },
          ],
          activeModel: { providerId: "studio-missing-key", name: "studio-chat" },
        },
        null,
        2,
      ),
      "utf8",
    );

    const store = createMemoryKeyringStore();
    setKeyringStoreForTests(store);
    store.setPassword(
      PROVIDER_KEYRING_SERVICE,
      providerUnifiedSlotAccount("studio-configured", "apiKey"),
      "configured-token",
    );

    assert.equal(await hasResolvableExtensionProviderCredentials(spiritDataDir), false);

    store.setPassword(
      PROVIDER_KEYRING_SERVICE,
      providerUnifiedSlotAccount("studio-missing-key", "apiKey"),
      "second-token",
    );
    assert.equal(await hasResolvableExtensionProviderCredentials(spiritDataDir), true);
  });

  it("retains catalog-backed subagent selectors after live config.json edits (#8.4)", async () => {
    const spiritDataDir = await mkdtemp(path.join(tmpdir(), "acp-ph-84-"));
    const workspaceRoot = await mkdtemp(path.join(tmpdir(), "acp-ws-84-"));
    const extSrcDir = await mkdtemp(path.join(tmpdir(), "acp-ext-84-"));
    cleanups.push(
      () => rm(spiritDataDir, { recursive: true, force: true }),
      () => rm(workspaceRoot, { recursive: true, force: true }),
      () => rm(extSrcDir, { recursive: true, force: true }),
    );

    const fakeExtDir = path.join(extSrcDir, "acp-studio-provider");
    await writeMinimalProviderExtension(fakeExtDir);
    const manager = createHostExtensionManager({ spiritDataDir, hostKind: "cli" });
    await manager.installPreparedDirectory({ preparedDirectoryPath: fakeExtDir });

    const archive = new ProviderModelArchive(spiritDataDir);
    await archive.write({
      instanceId: "studio",
      extensionId: "built-in/acp-studio-provider",
      provider: "studio",
      fetchedAtUnixMs: Date.now(),
      credentialFingerprint: "fp",
      ttlMs: 60_000,
      models: [
        { name: "catalog-chat-1", capabilities: ["languageModel"] },
        { name: "catalog-chat-2", capabilities: ["languageModel"] },
        { name: "catalog-image-only", capabilities: ["imageGeneration"] },
      ],
    });

    const configPath = path.join(spiritDataDir, "config.json");
    await writeFile(
      configPath,
      JSON.stringify(
        {
          schemaVersion: 1,
          providers: [
            {
              id: "studio",
              extensionId: "built-in/acp-studio-provider",
              provider: "studio",
              config: {},
              models: [{ name: "catalog-chat-1" }, { name: "catalog-image-only" }],
            },
          ],
          activeModel: { providerId: "studio", name: "catalog-chat-1" },
        },
        null,
        2,
      ),
      "utf8",
    );

    const store = createMemoryKeyringStore();
    setKeyringStoreForTests(store);
    store.setPassword(
      PROVIDER_KEYRING_SERVICE,
      providerUnifiedSlotAccount("studio", "apiKey"),
      "acp-secret-token",
    );

    const result = await createAcpRuntime({ workspaceRoot, spiritDataDir }, () => {});
    cleanups.push(() => result.dispose());

    const initialDesc = JSON.stringify(result.toolExecutor.codeModeToolDescriptors());
    assert.match(initialDesc, /studio::catalog-chat-1/);
    assert.doesNotMatch(initialDesc, /studio::catalog-image-only/);

    // Edit config.json live to add a second catalog-backed model (no inline profile).
    await writeFile(
      configPath,
      JSON.stringify(
        {
          schemaVersion: 1,
          providers: [
            {
              id: "studio",
              extensionId: "built-in/acp-studio-provider",
              provider: "studio",
              config: {},
              models: [
                { name: "catalog-chat-1" },
                { name: "catalog-chat-2" },
                { name: "catalog-image-only" },
              ],
            },
          ],
          activeModel: { providerId: "studio", name: "catalog-chat-1" },
        },
        null,
        2,
      ),
      "utf8",
    );

    const refreshedDesc = JSON.stringify(result.toolExecutor.codeModeToolDescriptors());
    assert.match(refreshedDesc, /studio::catalog-chat-1/);
    assert.match(refreshedDesc, /studio::catalog-chat-2/);
    assert.doesNotMatch(refreshedDesc, /studio::catalog-image-only/);
  });

  it("confines ACP provider assets.read to host-managed roots and per-request handles (#8.5)", async () => {
    const spiritDataDir = await mkdtemp(path.join(tmpdir(), "acp-assets-85-"));
    const outsideDir = await mkdtemp(path.join(tmpdir(), "acp-outside-85-"));
    cleanups.push(
      () => rm(spiritDataDir, { recursive: true, force: true }),
      () => rm(outsideDir, { recursive: true, force: true }),
    );

    const secretPath = path.join(outsideDir, "secret.txt");
    await writeFile(secretPath, "top-secret", "utf8");

    const assets = createAcpProviderAssetsAccessor(spiritDataDir);

    // Saved generated asset is readable.
    const saved = await assets.save(new Uint8Array([1, 2, 3]), "image/png", "out.png");
    const savedRead = await assets.read(saved);
    assert.deepEqual([...savedRead.bytes], [1, 2, 3]);
    assert.equal(savedRead.mimeType, "image/png");

    // Arbitrary absolute host path outside managed roots is rejected.
    await assert.rejects(() => assets.read({ id: secretPath }), /outside allowed host asset/u);

    // Relative path traversal is rejected.
    await assert.rejects(
      () => assets.read({ id: "../config.json" }),
      /outside allowed host asset/u,
    );

    // Symlink inside generated-assets pointing outside is rejected.
    const escapedLink = path.join(spiritDataDir, "generated-assets", "escape.png");
    await symlink(secretPath, escapedLink);
    await assert.rejects(() => assets.read({ id: escapedLink }), /escapes allowed host asset/u);

    // Managed spirit://generated/image/<basename> ref resolves under generated-images.
    const managedDir = path.join(spiritDataDir, "generated-images");
    await mkdir(managedDir, { recursive: true });
    await writeFile(path.join(managedDir, "managed.png"), new Uint8Array([9, 8, 7]));
    const managedRead = await assets.read({ id: "spirit://generated/image/managed.png" });
    assert.deepEqual([...managedRead.bytes], [9, 8, 7]);

    // Scoped per-request handle grants read access only until released.
    const handle = assets.allowRequestAsset({ filePath: secretPath, mimeType: "text/plain" });
    const handleRead = await assets.read({ id: handle.id });
    assert.equal(Buffer.from(handleRead.bytes).toString("utf8"), "top-secret");
    handle.release();
    await assert.rejects(() => assets.read({ id: handle.id }), /invalid or expired/u);
  });

  it("forwards generateImage referenceImages via scoped handles and revokes them afterwards (#8.5)", async () => {
    const spiritDataDir = await mkdtemp(path.join(tmpdir(), "acp-img-85-"));
    const workspaceRoot = await mkdtemp(path.join(tmpdir(), "acp-img-ws-85-"));
    const outsideDir = await mkdtemp(path.join(tmpdir(), "acp-img-out-85-"));
    const extSrcDir = await mkdtemp(path.join(tmpdir(), "acp-img-ext-85-"));
    const captureKey = `__spiritAcpRefImgCapture_${Date.now()}_${Math.random().toString(36).slice(2)}`;
    const captured: {
      refCount?: number;
      refBytes?: number[];
      handleId?: string;
      toolResults?: string[];
      assets?: { read: (ref: { id: string }) => Promise<unknown> };
    } = {};
    (globalThis as Record<string, unknown>)[captureKey] = captured;
    cleanups.push(
      () => {
        delete (globalThis as Record<string, unknown>)[captureKey];
      },
      () => rm(spiritDataDir, { recursive: true, force: true }),
      () => rm(workspaceRoot, { recursive: true, force: true }),
      () => rm(outsideDir, { recursive: true, force: true }),
      () => rm(extSrcDir, { recursive: true, force: true }),
    );

    await writeFile(path.join(workspaceRoot, "ref.png"), new Uint8Array([11, 22, 33, 44]));
    const outsideSecret = path.join(outsideDir, "outside.png");
    await writeFile(outsideSecret, new Uint8Array([99, 98]));

    const fakeExtDir = path.join(extSrcDir, "acp-img-provider");
    await mkdir(path.join(fakeExtDir, ".spirit"), { recursive: true });
    await writeFile(
      path.join(fakeExtDir, "package.json"),
      JSON.stringify({ name: "acp-img-provider", version: "1.0.0", main: "index.mjs" }),
      "utf8",
    );
    await writeFile(
      path.join(fakeExtDir, "icon.svg"),
      '<svg xmlns="http://www.w3.org/2000/svg"></svg>',
      "utf8",
    );
    await writeFile(
      path.join(fakeExtDir, ".spirit", "extension.json"),
      JSON.stringify({
        schemaVersion: 1,
        sourceId: "built-in",
        name: "acp-img-provider",
        version: "1.0.0",
        displayName: { message: "metadata.displayName" },
        description: { message: "metadata.description" },
        keywords: [{ message: "metadata.keyword" }],
        defaultLocale: "en",
        messages: {
          en: {
            metadata: {
              displayName: "ACP Image Provider",
              description: "Synthetic provider for image reference test.",
              keyword: "provider",
            },
            provider: { displayName: "ACP Image Engine" },
          },
        },
        manifest: {
          supportedHosts: ["cli", "desktop"],
          requestedCapabilities: ["provider"],
          contributes: {
            providers: [
              {
                id: "img-engine",
                displayName: { message: "provider.displayName" },
                icon: { type: "file", path: "icon.svg" },
                capabilities: ["chat", "imageGeneration"],
                models: { catalog: false, manual: true },
                credentialSlots: [],
                connectForm: { fields: [] },
              },
            ],
          },
        },
      }),
      "utf8",
    );
    await writeFile(
      path.join(fakeExtDir, "index.mjs"),
      `
export function activate() {
  return {
    providers: {
      "img-engine": {
        async createInstance(ctx) {
          return {
            chat: {
              async *streamTurn(req) {
                const hasToolResult = (req.messages || []).some((m) => m.role === "tool");
                if (!hasToolResult) {
                  yield {
                    type: "finish",
                    result: {
                      assistant: {
                        role: "assistant",
                        content: [],
                        toolCalls: [
                          {
                            id: "call_img_1",
                            name: "execute",
                            arguments: {
                              code: 'return await tools.media.generate_image({ prompt: "remix reference", reference_images: ["ref.png"] });',
                            },
                          },
                          {
                            id: "call_img_outside",
                            name: "execute",
                            arguments: {
                              code: 'return await tools.media.generate_image({ prompt: "attempt outside read", reference_images: [' + ${JSON.stringify(JSON.stringify(outsideSecret))} + '] });',
                            },
                          },
                        ],
                      },
                      usage: { inputTokens: 5, outputTokens: 5 },
                      finishReason: "tool-calls",
                    },
                  };
                  return;
                }
                const toolMessages = (req.messages || []).filter((m) => m.role === "tool");
                globalThis[${JSON.stringify(captureKey)}].toolResults = toolMessages.map((m) =>
                  typeof m.content === "string" ? m.content : JSON.stringify(m.content),
                );
                yield { type: "text-delta", delta: "image done" };
                yield {
                  type: "finish",
                  result: {
                    assistant: {
                      role: "assistant",
                      content: [{ type: "text", text: "image done" }],
                    },
                    usage: { inputTokens: 5, outputTokens: 5 },
                    finishReason: "stop",
                  },
                };
              },
            },
            imageGeneration: {
              async generate(req) {
                const cap = globalThis[${JSON.stringify(captureKey)}];
                cap.refCount = req.referenceImages?.length ?? 0;
                cap.assets = ctx.assets;
                if (req.referenceImages && req.referenceImages[0]) {
                  cap.handleId = req.referenceImages[0].id;
                  const read = await ctx.assets.read(req.referenceImages[0]);
                  cap.refBytes = [...read.bytes];
                }
                const saved = await ctx.assets.save(new Uint8Array([5, 6]), "image/png", "gen.png");
                return { images: [{ asset: saved }] };
              },
            },
          };
        },
      },
    },
  };
}
`,
      "utf8",
    );

    const manager = createHostExtensionManager({ spiritDataDir, hostKind: "cli" });
    await manager.installPreparedDirectory({ preparedDirectoryPath: fakeExtDir });

    await writeFile(
      path.join(spiritDataDir, "config.json"),
      JSON.stringify({
        schemaVersion: 1,
        providers: [
          {
            id: "img-engine",
            extensionId: "built-in/acp-img-provider",
            provider: "img-engine",
            config: {},
            models: [
              { name: "img-chat", profile: { capabilities: ["languageModel"] } },
              { name: "img-gen", profile: { capabilities: ["imageGeneration"] } },
            ],
          },
        ],
        activeModel: { providerId: "img-engine", name: "img-chat" },
        imageGenerationModel: { providerId: "img-engine", name: "img-gen" },
      }),
      "utf8",
    );

    const result = await createAcpRuntime({ workspaceRoot, spiritDataDir }, () => {});
    cleanups.push(() => result.dispose());
    result.toolExecutor.setBuiltInLazyTools([
      {
        server: "media",
        toolName: "generate_image",
        description: "Generate or edit an image.",
        inputSchema: {
          type: "object",
          required: ["prompt"],
          properties: {
            prompt: { type: "string" },
            reference_images: { type: "array", items: { type: "string" } },
          },
        },
      },
    ]);

    const turn = await result.runtime.submitUserTurn("generate an edited image");
    assert.equal(turn.kind, "completed");
    assert.equal(captured.refCount, 1);
    assert.deepEqual(captured.refBytes, [11, 22, 33, 44]);
    assert.ok(captured.handleId?.startsWith("spirit-asset-handle:"));
    assert.ok(
      captured.toolResults?.some((text) =>
        /outside the workspace and host-managed asset directories/u.test(text),
      ),
    );
    // Handle must be revoked after generateImage returns.
    await assert.rejects(
      () => captured.assets!.read({ id: captured.handleId! }),
      /invalid or expired/u,
    );
  });
});
