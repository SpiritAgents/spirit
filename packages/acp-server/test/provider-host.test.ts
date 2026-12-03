import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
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
    assert.equal(
      turn.kind,
      "completed",
      turn.kind === "failed" ? `ACP turn failed: ${turn.error}` : undefined,
    );
    assert.equal(turn.assistantText, "ACP turn ok: studio-chat");

    // Verify subagent selector description includes known languageModel and excludes unknown-profile model.
    const descriptors = result.toolExecutor.codeModeToolDescriptors();
    const subagentDesc = JSON.stringify(descriptors);
    assert.match(subagentDesc, /studio::studio-chat/);
    assert.doesNotMatch(subagentDesc, /studio::studio-unknown/);
  });
});
