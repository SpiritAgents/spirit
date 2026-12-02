import assert from "node:assert/strict";

import { InMemoryTransport } from "@modelcontextprotocol/server";
import type { SpiritDesktopActionHost } from "@spiritagent/extension-toolkit/desktop-ui";
import { test } from "vitest";

import { createBrowserMcpServer } from "./browser-mcp-server.js";

function fakeHost(): SpiritDesktopActionHost {
  return {
    tabs: {
      list: async () => [
        {
          id: "tab-1",
          kind: "extension",
          extensionId: "built-in/browser",
          contributionId: "browser",
          instanceId: "tab-1",
          channelId: "channel-1",
          scope: { kind: "window-shared" },
          initialParams: { url: "https://example.com/inbox?token=1" },
          tabTitle: "Inbox",
          windowId: "main",
          active: true,
        },
      ],
    },
    webViews: {
      list: async () => [],
      onChange: () => () => {},
    },
  } as unknown as SpiritDesktopActionHost;
}

/** Sends JSON-RPC requests to the server over an in-memory pair. */
async function connect() {
  const [client, serverSide] = InMemoryTransport.createLinkedPair();
  const server = createBrowserMcpServer(fakeHost());
  await server.connect(serverSide);
  const pending = new Map<number, (message: Record<string, unknown>) => void>();
  client.onmessage = (message) => {
    const record = message as Record<string, unknown>;
    pending.get(record.id as number)?.(record);
  };
  await client.start();
  let nextId = 1;
  const request = (method: string, params: Record<string, unknown> = {}) =>
    new Promise<Record<string, unknown>>((resolve) => {
      const id = nextId++;
      pending.set(id, resolve);
      void client.send({ jsonrpc: "2.0", id, method, params });
    });
  await request("initialize", {
    protocolVersion: "2025-11-25",
    capabilities: { experimental: { "spirit/access": {} } },
    clientInfo: { name: "test", version: "1.0.0" },
  });
  await client.send({ jsonrpc: "2.0", method: "notifications/initialized" });
  return { request, close: () => server.close() };
}

test("declares spirit/access on every tab tool and resolves approval subjects", async () => {
  const { request, close } = await connect();
  try {
    const listed = (await request("tools/list")).result as {
      tools: Array<{ name: string; ["_meta"]?: Record<string, unknown> }>;
    };
    const byName = new Map(listed.tools.map((tool) => [tool.name, tool]));
    assert.ok(byName.has("tabs.list") && byName.has("network.get") && byName.has("files.upload"));
    assert.equal(byName.get("tabs.list")?.["_meta"]?.["spirit/access"], undefined);
    assert.deepEqual(byName.get("tabs.open")?.["_meta"]?.["spirit/access"], {
      scope: "tab",
      creates: true,
    });
    assert.deepEqual(byName.get("snapshot")?.["_meta"]?.["spirit/access"], {
      scope: "tab",
      argument: "tabId",
    });
    assert.deepEqual(byName.get("files.upload")?.["_meta"]?.["spirit/access"], {
      scope: "tab",
      argument: "tabId",
      paths: [{ argument: "paths", access: "read" }],
    });
    for (const tool of listed.tools) {
      if (tool.name !== "tabs.list" && tool.name !== "tabs.open") {
        assert.ok(tool["_meta"]?.["spirit/access"], `${tool.name} must declare spirit/access`);
      }
    }

    const openSubject = await request("spirit/access/resolve", {
      name: "tabs.open",
      arguments: { url: "localhost.test:8080/app" },
    });
    assert.deepEqual(openSubject.result, { subject: "https://localhost.test:8080" });
    const tabSubject = await request("spirit/access/resolve", {
      name: "snapshot",
      arguments: { tabId: "tab-1" },
    });
    assert.deepEqual(tabSubject.result, { subject: "https://example.com" });
    const missing = await request("spirit/access/resolve", {
      name: "snapshot",
      arguments: { tabId: "missing" },
    });
    assert.match(String((missing.error as { message?: string })?.message), /Unknown browser tab/);

    const tabs = (await request("tools/call", { name: "tabs.list", arguments: {} })).result as {
      structuredContent: { tabs: Array<{ id: string; url: string; active: boolean }> };
    };
    assert.deepEqual(tabs.structuredContent.tabs[0], {
      id: "tab-1",
      url: "https://example.com/inbox?token=1",
      title: "Inbox",
      loading: false,
      canGoBack: false,
      canGoForward: false,
      active: true,
    });
  } finally {
    await close();
  }
});
