import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "vitest";

import { deriveSessionPromptCacheKey } from "@spiritagent/agent-core";
import { setKeyringStoreForTests } from "@spiritagent/config/credentials";

import { DaemonExtensionRuntime } from "../src/extension-runtime.js";
import { DaemonProviderRuntime } from "../src/provider-runtime.js";
import { createServerRuntime } from "../src/runtime-factory.js";

function installFakeProviderExtension(root: string): {
  emptyBuiltInRoot: string;
  extDir: string;
} {
  const emptyBuiltInRoot = join(root, "built-in");
  mkdirSync(join(emptyBuiltInRoot, ".spirit"), { recursive: true });
  writeFileSync(
    join(emptyBuiltInRoot, ".spirit", "marketplace.json"),
    JSON.stringify({
      schemaVersion: 1,
      name: "built-in",
      displayName: "Built-in",
      extensions: [],
    }),
  );
  const extDir = join(root, "ext-src", "studio-provider");
  mkdirSync(join(extDir, ".spirit"), { recursive: true });
  writeFileSync(
    join(extDir, "package.json"),
    JSON.stringify({ name: "studio-provider", version: "1.0.0", main: "index.mjs" }),
  );
  writeFileSync(join(extDir, "icon.svg"), `<svg xmlns="http://www.w3.org/2000/svg"></svg>\n`);
  writeFileSync(
    join(extDir, ".spirit", "extension.json"),
    JSON.stringify({
      schemaVersion: 1,
      sourceId: "built-in",
      name: "studio-provider",
      version: "1.0.0",
      displayName: { message: "metadata.displayName" },
      description: { message: "metadata.description" },
      keywords: [{ message: "metadata.keyword" }],
      defaultLocale: "en",
      messages: {
        en: {
          metadata: {
            displayName: "Studio Provider Extension",
            description: "Synthetic provider for runtime-factory tests.",
            keyword: "provider",
          },
          provider: {
            displayName: "Studio Engine",
            keyLabel: "API Key",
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
    }),
  );
  writeFileSync(
    join(extDir, "index.mjs"),
    `export default {
      createProvider() {
        return {
          chat: {
            async *streamTurn() {
              yield { type: "text-delta", text: "ok" };
              yield { type: "finish", finishReason: "stop" };
            },
          },
        };
      },
    };\n`,
  );
  return { emptyBuiltInRoot, extDir };
}

test("server export uses the provider contribution display name and derives session prompt cache key", async () => {
  const root = mkdtempSync(join(tmpdir(), "rf-"));
  const spiritDataDir = join(root, "data");
  const workspaceRoot = join(root, "ws");
  mkdirSync(spiritDataDir, { recursive: true });
  mkdirSync(workspaceRoot, { recursive: true });
  const { emptyBuiltInRoot, extDir } = installFakeProviderExtension(root);

  writeFileSync(
    join(spiritDataDir, "config.json"),
    JSON.stringify({
      schemaVersion: 1,
      providers: [
        {
          id: "studio",
          extensionId: "built-in/studio-provider",
          provider: "studio",
          config: {},
          credentials: { apiKey: { value: "test-key" } },
          models: [{ name: "studio-chat-1" }],
        },
      ],
      activeModel: { providerId: "studio", name: "studio-chat-1" },
    }),
  );
  setKeyringStoreForTests({
    getPassword: () => undefined,
    setPassword: () => {},
    deletePassword: () => {},
  });

  const extensionRuntime = new DaemonExtensionRuntime({
    spiritDataDir,
    builtInRegistryRoot: emptyBuiltInRoot,
  });
  await extensionRuntime.manager.installPreparedDirectory({ preparedDirectoryPath: extDir });
  const providerRuntime = new DaemonProviderRuntime({
    spiritDataDir,
    extensionRuntime,
  });

  let result: Awaited<ReturnType<typeof createServerRuntime>> | undefined;
  try {
    const sessionId = randomUUID();
    result = await createServerRuntime({
      workspaceRoot,
      spiritDataDir,
      sessionId,
      hostKind: "desktop",
      approvalLevel: "default",
      extensionRuntime,
      providerRuntime,
      onEvent: () => {},
    });
    assert.equal(result.transportConfig.promptCacheKey, deriveSessionPromptCacheKey(sessionId));
    const exported = (await result.exportState()) as {
      systemPrompts: Record<string, unknown>;
    };
    const prompt = exported.systemPrompts.tool_agent;
    assert.ok(typeof prompt === "string");
    assert.match(prompt, /The user's model is studio-chat-1 from Studio Engine\./);
    assert.doesNotMatch(prompt, /@ai-sdk\//);
  } finally {
    setKeyringStoreForTests(undefined);
    await result?.dispose();
    await providerRuntime.dispose();
    await extensionRuntime.dispose();
    rmSync(root, { recursive: true, force: true });
  }
});
