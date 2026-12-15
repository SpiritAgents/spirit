import assert from "node:assert/strict";

import { InMemoryTransport } from "@modelcontextprotocol/server";
import type { SpiritDesktopActionHost } from "@spiritagent/extension-sdk";
import { test } from "vitest";

import { formatBrowserUseResourceApproval } from "../locales.js";
import { createBrowserMcpServer } from "./browser-mcp-server.js";

function fakeHost(tabUrl = "https://example.com/inbox?token=1"): SpiritDesktopActionHost {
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
          initialParams: { url: tabUrl },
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
async function connect(productName = "Spirit", tabUrl?: string) {
  const [client, serverSide] = InMemoryTransport.createLinkedPair();
  const server = createBrowserMcpServer({
    host: fakeHost(tabUrl),
    product: { name: productName },
  });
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

    const openPrompt = await request("spirit/access/resolve", {
      name: "tabs.open",
      arguments: { url: "localhost.test:8080/app" },
      locale: "en-US",
    });
    assert.deepEqual(openPrompt.result, {
      title: "Allow Spirit to use https://localhost.test:8080?",
    });
    const tabPrompt = await request("spirit/access/resolve", {
      name: "snapshot",
      arguments: { tabId: "tab-1" },
      locale: "en-US",
    });
    assert.deepEqual(tabPrompt.result, {
      title: "Allow Spirit to use https://example.com?",
    });
    const localizedPrompt = await request("spirit/access/resolve", {
      name: "snapshot",
      arguments: { tabId: "tab-1" },
      locale: "zh-Hans-CN",
    });
    assert.deepEqual(localizedPrompt.result, {
      title: "是否允许 Spirit 使用 https://example.com？",
    });
    const missing = await request("spirit/access/resolve", {
      name: "snapshot",
      arguments: { tabId: "missing" },
      locale: "en-US",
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

test("interpolates custom product name in localized approval prompts", async () => {
  const { request, close } = await connect("Acme Agent");
  try {
    const prompt = await request("spirit/access/resolve", {
      name: "snapshot",
      arguments: { tabId: "tab-1" },
      locale: "ja",
    });
    assert.deepEqual(prompt.result, {
      title: "Acme Agent に https://example.com の使用を許可しますか？",
    });
  } finally {
    await close();
  }
});

test("preserves $-patterns and ignores Object.prototype locale keys in approval prompts", async () => {
  const dollarProduct = "Spirit $$ $& $` $'";
  const dollarUrl = "file:///a$$b/$&/c$`d/$'e";
  const { request, close } = await connect(dollarProduct, dollarUrl);
  try {
    const prompt = await request("spirit/access/resolve", {
      name: "snapshot",
      arguments: { tabId: "tab-1" },
      locale: "en-US",
    });
    assert.deepEqual(prompt.result, {
      title: `Allow ${dollarProduct} to use ${dollarUrl}?`,
    });

    for (const protoLocale of ["constructor", "toString", "valueOf", "hasOwnProperty-xx"]) {
      const fallback = await request("spirit/access/resolve", {
        name: "snapshot",
        arguments: { tabId: "tab-1" },
        locale: protoLocale,
      });
      assert.deepEqual(fallback.result, {
        title: `Allow ${dollarProduct} to use ${dollarUrl}?`,
      });
    }

    assert.equal(
      formatBrowserUseResourceApproval("constructor", dollarProduct, dollarUrl),
      `Allow ${dollarProduct} to use ${dollarUrl}?`,
    );
  } finally {
    await close();
  }
});
