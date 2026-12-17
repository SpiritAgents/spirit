import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { onTestFinished } from "vitest";

import type { KeyringStore } from "@spiritagent/config/credentials";
import { createHostExtensionManager } from "@spiritagent/extensions";

import { ProviderHostRegistry, type ProviderHostRegistryOptions } from "./registry.js";

export function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
}

export async function providerWorkspace() {
  const root = await mkdtemp(path.join(tmpdir(), "spirit-provider-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const spiritDataDir = path.join(root, "data");
  await mkdir(spiritDataDir);
  const manager = createHostExtensionManager({ spiritDataDir });
  function createRegistry(
    options: Omit<ProviderHostRegistryOptions, "spiritDataDir" | "extensionManager"> = {},
  ) {
    const registry = new ProviderHostRegistry({
      spiritDataDir,
      extensionManager: manager,
      ...options,
    });
    onTestFinished(() => registry.dispose());
    return registry;
  }
  return { spiritDataDir, srcDir: path.join(root, "src"), manager, createRegistry };
}

interface PreparedTestExtensionOptions {
  name: string;
  messages: Record<string, Record<string, unknown>>;
  providers: Record<string, unknown>[];
  authorizations?: Record<string, unknown>[];
  entry?: string;
  files?: Record<string, string>;
}

export async function writePreparedProviderExtension(
  dir: string,
  { name, messages, providers, authorizations, entry, files }: PreparedTestExtensionOptions,
): Promise<void> {
  await mkdir(path.join(dir, ".spirit"), { recursive: true });
  const version = "1.0.0";
  const main = entry ? "index.mjs" : undefined;
  await writeFile(path.join(dir, "package.json"), JSON.stringify({ name, version, main }));
  const dump = {
    schemaVersion: 1,
    sourceId: "built-in",
    name,
    version,
    displayName: { message: "metadata.displayName" },
    description: { message: "metadata.description" },
    keywords: [{ message: "metadata.keyword" }],
    defaultLocale: "en-US",
    messages,
    manifest: {
      supportedHosts: ["cli", "desktop"],
      requestedCapabilities: ["provider"],
      contributes: {
        authorizations,
        providers: providers.map((provider) => ({
          displayName: { message: "provider.displayName" },
          icon: { type: "file", path: "icon.svg" },
          connectForm: { fields: [] },
          ...provider,
        })),
      },
    },
  };
  await writeFile(path.join(dir, ".spirit", "extension.json"), JSON.stringify(dump));
  if (entry) await writeFile(path.join(dir, "index.mjs"), entry);
  const assets = files ?? { "icon.svg": '<svg xmlns="http://www.w3.org/2000/svg"></svg>' };
  for (const [relativePath, content] of Object.entries(assets)) {
    const target = path.join(dir, relativePath);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, content);
  }
}

export function createMemoryKeyringStore() {
  const raw = new Map<string, string>();
  const key = (service: string, account: string) => `${service}\0${account}`;
  const store: KeyringStore = {
    getPassword(service, account) {
      return raw.get(key(service, account));
    },
    setPassword(service, account, password) {
      raw.set(key(service, account), password);
    },
    deletePassword(service, account) {
      raw.delete(key(service, account));
    },
  };
  return { store, raw };
}
