import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "vitest";

import {
  evaluateProviderModelReadiness,
  isProviderModelReady,
} from "@spiritagent/api/provider-readiness";
import { SPIRIT_CONFIG_SCHEMA_VERSION } from "@spiritagent/config";
import type { KeyringStore } from "@spiritagent/config/credentials";
import type { ExtensionSpiritConfigFile } from "@spiritagent/config/provider-config";
import {
  PROVIDER_KEYRING_SERVICE,
  providerUnifiedSlotAccount,
} from "@spiritagent/config/provider-credentials";
import { createHostExtensionManager } from "@spiritagent/extensions";
import { ProviderHostRegistry } from "@spiritagent/provider-host";

import { DaemonProviderRuntime } from "../src/provider-runtime.js";
import { resolveProviderSessionBinding } from "../src/runtime-factory/provider-binding.js";

const tempDirs: string[] = [];
afterEach(async () => {
  for (const dir of tempDirs.splice(0).reverse()) {
    await rm(dir, { recursive: true, force: true });
  }
});

function createMemoryKeyringStore(): { store: KeyringStore; map: Map<string, string> } {
  const map = new Map<string, string>();
  const key = (service: string, account: string) => `${service}\0${account}`;
  return {
    map,
    store: {
      getPassword(service, account) {
        return map.get(key(service, account));
      },
      setPassword(service, account, password) {
        map.set(key(service, account), password);
      },
      deletePassword(service, account) {
        return map.delete(key(service, account));
      },
    },
  };
}

async function installReadinessProviderExtension(srcDir: string): Promise<string> {
  const extDir = path.join(srcDir, "readiness-ext");
  await mkdir(path.join(extDir, ".spirit"), { recursive: true });
  await writeFile(
    path.join(extDir, "package.json"),
    JSON.stringify({ name: "readiness-ext", version: "1.0.0", main: "index.mjs" }),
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
      name: "readiness-ext",
      version: "1.0.0",
      displayName: { message: "metadata.displayName" },
      description: { message: "metadata.description" },
      keywords: [{ message: "metadata.keyword" }],
      defaultLocale: "en-US",
      messages: {
        "en-US": {
          metadata: {
            displayName: "Readiness Test Extension",
            description: "Synthetic provider for readiness parity tests.",
            keyword: "provider",
          },
          provider: {
            requiredName: "Required Auth Provider",
            optionalName: "Optional Auth Provider",
          },
        },
      },
      manifest: {
        supportedHosts: ["cli", "desktop"],
        requestedCapabilities: ["provider"],
        contributes: {
          providers: [
            {
              id: "required-auth",
              displayName: { message: "provider.requiredName" },
              icon: { type: "file", path: "icon.svg" },
              capabilities: ["chat"],
              models: { catalog: false, manual: true },
              credentialSlots: [{ key: "apiKey", required: true }],
              connectForm: { fields: [] },
            },
            {
              id: "optional-auth",
              displayName: { message: "provider.optionalName" },
              icon: { type: "file", path: "icon.svg" },
              capabilities: ["chat"],
              models: { catalog: false, manual: true },
              credentialSlots: [{ key: "apiKey", required: false }],
              connectForm: { fields: [] },
            },
          ],
        },
      },
    }),
  );
  await writeFile(
    path.join(extDir, "index.mjs"),
    `export function activate() { throw new Error("readiness inspection must not activate"); }\n`,
  );
  return extDir;
}

describe("ProviderHostRegistry + Daemon + shared readiness contract parity", () => {
  it("agrees across missing required creds, all-optional creds, missing model, disabled instance, valid auth, and invalidated creds", async () => {
    const spiritDataDir = await mkdtemp(path.join(tmpdir(), "spirit-srv-readiness-"));
    const srcDir = await mkdtemp(path.join(tmpdir(), "spirit-srv-readiness-src-"));
    tempDirs.push(spiritDataDir, srcDir);

    const extDir = await installReadinessProviderExtension(srcDir);
    const extensionManager = createHostExtensionManager({ spiritDataDir });
    await extensionManager.installPreparedDirectory({ preparedDirectoryPath: extDir });

    const { store } = createMemoryKeyringStore();
    const registry = new ProviderHostRegistry({
      spiritDataDir,
      extensionManager,
      keyringStore: store,
      env: {},
    });

    const config: ExtensionSpiritConfigFile = {
      schemaVersion: SPIRIT_CONFIG_SCHEMA_VERSION,
      providers: [
        {
          id: "req-missing",
          extensionId: "built-in/readiness-ext",
          provider: "required-auth",
          config: {},
          manualModels: [{ name: "m1" }],
        },
        {
          id: "opt-local",
          extensionId: "built-in/readiness-ext",
          provider: "optional-auth",
          config: {},
          manualModels: [{ name: "m1" }],
        },
        {
          id: "req-disabled",
          extensionId: "built-in/readiness-ext",
          provider: "required-auth",
          enabled: false,
          config: {},
          credentials: { apiKey: { value: "valid-key" } },
          manualModels: [{ name: "m1" }],
        },
        {
          id: "req-keyring",
          extensionId: "built-in/readiness-ext",
          provider: "required-auth",
          config: {},
          manualModels: [{ name: "m1" }],
        },
      ],
    };

    const providerRuntime = {
      registry,
      readConfig: async () => ({ kind: "extension" as const, config }),
      assets: { allowRequestAsset: () => ({ id: "a", release: () => {} }) },
    } as unknown as DaemonProviderRuntime;

    const assertParity = async (
      modelRef: { providerId: string; name: string },
      expectedReady: boolean,
    ) => {
      const inspected = await registry.inspectInstances(config);
      const sharedReady = isProviderModelReady(inspected, modelRef);
      const evaluated = evaluateProviderModelReadiness(inspected, modelRef);
      assert.equal(sharedReady, expectedReady);
      assert.equal(evaluated.ready, expectedReady);

      let daemonReady = false;
      try {
        await resolveProviderSessionBinding({
          sessionId: "sess-parity",
          providerRuntime,
          modelRef,
          requireConfiguredModel: true,
          getLatestInputTokens: () => undefined,
        });
        daemonReady = true;
      } catch {
        daemonReady = false;
      }
      assert.equal(daemonReady, expectedReady);
    };

    // 1. Missing required credentials
    await assertParity({ providerId: "req-missing", name: "m1" }, false);

    // 2. All-optional credentials
    await assertParity({ providerId: "opt-local", name: "m1" }, true);

    // 3. Missing model on ready credentialed instance
    await assertParity({ providerId: "opt-local", name: "missing-model" }, false);

    // 4. Disabled instance (even with credentials)
    await assertParity({ providerId: "req-disabled", name: "m1" }, false);

    // 5. Valid auth stored in keyring
    store.setPassword(
      PROVIDER_KEYRING_SERVICE,
      providerUnifiedSlotAccount("req-keyring", "apiKey"),
      "live-secret",
    );
    await assertParity({ providerId: "req-keyring", name: "m1" }, true);

    // 6. Invalidated credentials (removed from keyring)
    store.deletePassword(
      PROVIDER_KEYRING_SERVICE,
      providerUnifiedSlotAccount("req-keyring", "apiKey"),
    );
    await assertParity({ providerId: "req-keyring", name: "m1" }, false);
  });
});
