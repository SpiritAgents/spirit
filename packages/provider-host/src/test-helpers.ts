import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

import type { KeyringStore } from "@spiritagent/config/credentials";
import {
  buildShardedKeyringPrimary,
  parseShardedKeyringPrimary,
  shardKeyringAccount,
  splitKeyringPassword,
} from "@spiritagent/config/keyring-secret";

export interface PreparedTestExtensionOptions {
  sourceId?: string;
  name: string;
  version?: string;
  main?: string;
  messages: Record<string, Record<string, unknown>>;
  manifest: Record<string, unknown>;
  files?: Record<string, string>;
}

/** Writes a prepared extension directory installable via `HostExtensionManager.installPreparedDirectory`. */
export async function writePreparedProviderExtension(
  dir: string,
  options: PreparedTestExtensionOptions,
): Promise<void> {
  await mkdir(path.join(dir, ".spirit"), { recursive: true });
  await writeFile(
    path.join(dir, "package.json"),
    `${JSON.stringify(
      {
        name: options.name,
        version: options.version ?? "1.0.0",
        ...(options.main ? { main: options.main } : {}),
      },
      null,
      2,
    )}\n`,
    "utf8",
  );
  const dump = {
    schemaVersion: 1,
    sourceId: options.sourceId ?? "built-in",
    name: options.name,
    version: options.version ?? "1.0.0",
    displayName: { message: "metadata.displayName" },
    description: { message: "metadata.description" },
    keywords: [{ message: "metadata.keyword" }],
    defaultLocale: "en-US",
    messages: options.messages,
    manifest: options.manifest,
  };
  await writeFile(
    path.join(dir, ".spirit", "extension.json"),
    `${JSON.stringify(dump, null, 2)}\n`,
    "utf8",
  );
  for (const [relativePath, content] of Object.entries(options.files ?? {})) {
    const target = path.join(dir, ...relativePath.split("/"));
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, content, "utf8");
  }
}

/** In-memory KeyringStore mirroring `keyring-secret.ts` sharding behavior for isolated tests. */
export function createMemoryKeyringStore(): {
  store: KeyringStore;
  raw: Map<string, string>;
} {
  const raw = new Map<string, string>();
  const key = (service: string, account: string) => `${service}\0${account}`;

  const deleteEntry = (service: string, account: string) => {
    const primary = raw.get(key(service, account));
    const shardCount = primary ? parseShardedKeyringPrimary(primary) : undefined;
    if (shardCount !== undefined) {
      for (let i = 0; i < shardCount; i += 1) {
        raw.delete(key(service, shardKeyringAccount(account, i)));
      }
    }
    raw.delete(key(service, account));
  };

  const store: KeyringStore = {
    getPassword(service, account) {
      const primary = raw.get(key(service, account));
      if (primary === undefined) return undefined;
      const shardCount = parseShardedKeyringPrimary(primary);
      if (shardCount === undefined) return primary;
      let joined = "";
      for (let i = 0; i < shardCount; i += 1) {
        const chunk = raw.get(key(service, shardKeyringAccount(account, i)));
        if (chunk === undefined) return undefined;
        joined += chunk;
      }
      return joined;
    },
    setPassword(service, account, password) {
      deleteEntry(service, account);
      const chunks = splitKeyringPassword(password);
      if (chunks.length === 1) {
        raw.set(key(service, account), chunks[0]!);
        return;
      }
      for (let i = 0; i < chunks.length; i += 1) {
        raw.set(key(service, shardKeyringAccount(account, i)), chunks[i]!);
      }
      raw.set(key(service, account), buildShardedKeyringPrimary(chunks.length));
    },
    deletePassword(service, account) {
      deleteEntry(service, account);
    },
  };

  return { store, raw };
}
