import assert from "node:assert/strict";
import { InMemoryTransport } from "@modelcontextprotocol/client";
import { expect, test } from "vitest";

import type { McpExtensionServerTarget } from "./extension-transport.js";
import { McpService } from "./service.js";

test("extension servers without an attached host stay hidden instead of failing", async () => {
  let available = false;
  const listeners = new Set<(target: { extensionId: string; server: string }) => void>();
  const service = new McpService("/ws", false, {
    extraConfigs: () => ({
      servers: {
        hosted: { transport: { type: "extension", extensionId: "ext", server: "hosted" } },
      },
    }),
    extensionTransports: {
      isAvailable: () => available,
      open: () => {
        throw new Error("not attached");
      },
      onAvailabilityChange: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    },
  });
  try {
    await service.ensureToolingCache();
    assert.deepEqual(service.catalogSnapshot().servers, []);
    assert.equal(service.statusSnapshot().state === "error", false);
    available = true;
    assert.equal(listeners.size, 1);
  } finally {
    await service.dispose();
  }
  assert.equal(listeners.size, 0);
});

test("publishes fresh extension indexes while a sibling is still discovering", async () => {
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  let notify!: (target: McpExtensionServerTarget) => void;
  const target = (server: string) => ({ extensionId: "local", server });
  const config = (server: string) => ({
    transport: { type: "extension" as const, ...target(server) },
  });
  const versions = new Map<string, number>();
  const service = new McpService("/ws", false, {
    extraConfigs: () => ({
      servers: { a: config("a"), b: config("b"), slow: config("slow") },
    }),
    extensionTransports: {
      isAvailable: () => true,
      onAvailabilityChange: (listener) => {
        notify = listener;
        return () => {};
      },
      open: ({ server }) => {
        const version = (versions.get(server) ?? 0) + 1;
        versions.set(server, version);
        const name = server + version;
        const [client, peer] = InMemoryTransport.createLinkedPair();
        peer.onmessage = async (message) => {
          if (!("method" in message) || !("id" in message)) return;
          const reply = (result: Record<string, unknown>) =>
            peer.send({ jsonrpc: "2.0", id: message.id, result });
          if (message.method === "initialize") {
            return reply({
              protocolVersion: message.params?.protocolVersion,
              capabilities: { tools: {}, resources: {} },
              serverInfo: { name, version: "1.0.0" },
            });
          }
          if (message.method === "tools/list") {
            if (server === "slow") await pending;
            return reply({ tools: [{ name, inputSchema: { type: "object" } }] });
          }
          if (message.method === "resources/list") {
            return reply({ resources: [{ name, uri: "data://local/" + name }] });
          }
        };
        void peer.start();
        return client;
      },
    },
  });
  const complete = service.ensureToolingCache();
  try {
    const ready = (name: string) => service.ensureToolingCache(name);
    await Promise.all([ready("a"), ready("b")]);
    const original = service.toolIndexEntries();
    expect(original.map((tool) => tool.toolName).sort()).toEqual(["a1", "b1"]);
    for (const name of ["a", "b", "a"]) {
      notify(target(name));
      await ready(name);
    }
    expect(service.toolIndexEntries().map((tool) => tool.toolName)).toEqual(["b2", "a3"]);
    expect(
      service.catalogSnapshot().servers.flatMap((s) => s.resources.map((r) => r.name)),
    ).toEqual(["a3", "b2"]);
    expect(original.map((tool) => tool.toolName).sort()).toEqual(["a1", "b1"]);
    release();
    await complete;
    expect(service.toolIndexEntries().map((tool) => tool.toolName)).toEqual(["a3", "b2", "slow1"]);
  } finally {
    release();
    await complete;
    await service.dispose();
  }
});
