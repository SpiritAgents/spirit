import { once } from "node:events";
import { createServer, type RequestListener } from "node:http";
import { onTestFinished } from "vitest";

import type { ProviderInstanceContext } from "../src/contract.js";
import type { ProviderAssetRef } from "../src/types.js";

interface Asset {
  bytes: Uint8Array;
  mimeType: string;
  filename?: string;
}

export type SavedAsset = Asset & { ref: ProviderAssetRef };

interface ContextOptions {
  fetch?: typeof globalThis.fetch;
  assets?: Record<string, Asset>;
  savedAssets?: SavedAsset[];
}

export function providerFixture(instanceId: string, basePath: string, apiKey?: string) {
  async function startServer(handler: RequestListener) {
    const server = createServer(handler);
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    onTestFinished(() => {
      server.closeAllConnections();
      return server[Symbol.asyncDispose]();
    });
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Expected a TCP listener");
    const origin = `http://127.0.0.1:${address.port}`;
    return { origin, baseUrl: origin + basePath };
  }

  function createTestContext(
    config: ProviderInstanceContext["config"],
    secrets: Record<string, string> = apiKey ? { apiKey } : {},
    { fetch = globalThis.fetch, assets, savedAssets }: ContextOptions = {},
  ): ProviderInstanceContext {
    return {
      instanceId,
      config,
      credentials: {
        async get(slot) {
          return secrets[slot];
        },
        async update(slot, updater) {
          const next = await updater(secrets[slot]);
          if (next === undefined) delete secrets[slot];
          else secrets[slot] = next;
          return next;
        },
      },
      fetch,
      assets: {
        async read(ref) {
          const file = assets?.[ref.id];
          if (!file) throw new Error(`Unexpected asset read: ${ref.id}`);
          return file;
        },
        async save(bytes, mimeType) {
          if (!savedAssets) throw new Error("Unexpected asset save");
          const ref = {
            id: `asset-${savedAssets.length + 1}`,
            mimeType,
            byteLength: bytes.byteLength,
          };
          savedAssets.push({ bytes, mimeType, ref });
          return ref;
        },
      },
      log: { debug() {}, info() {}, warn() {}, error() {} },
      signal: new AbortController().signal,
    };
  }
  return { startServer, createTestContext };
}
