import { McpService } from "@spiritagent/agent-core";
import { DesktopExtensionMcpHost } from "@spiritagent/sessions/host/extension-mcp-host";
import type { ServerRpcClient } from "@spiritagent/sessions/host/server-connector";
import { expect, it } from "vitest";

import {
  EXTENSION_MCP_HOST_ATTACH,
  EXTENSION_MCP_HOST_CLOSED,
  EXTENSION_MCP_HOST_SEND,
} from "../src/protocol/methods.js";
import { ExtensionMcpHub, type ExtensionMcpRemoteHost } from "../src/extension-mcp-hub.js";

const TARGET = { extensionId: "built-in/notes", server: "notes" };

type Message = Record<string, unknown>;
interface FakeTransport {
  start(): Promise<void>;
  send(message: Message): Promise<void>;
  close(): Promise<void>;
  onmessage?: (message: Message) => void;
  onclose?: () => void;
}

/** A tiny MCP server with one tool, counting live instances. */
function createNotesServer(live: Set<object>) {
  let transport: FakeTransport | undefined;
  const server = {
    async connect(next: FakeTransport) {
      transport = next;
      live.add(server);
      next.onclose = () => live.delete(server);
      next.onmessage = (raw) => {
        const message = raw as { id?: unknown; method?: string; params?: Message };
        const reply = (result: unknown) =>
          void next.send({ jsonrpc: "2.0", id: message.id, result });
        if (message.method === "initialize") {
          reply({
            protocolVersion: message.params?.protocolVersion,
            capabilities: { tools: {} },
            serverInfo: { name: "notes", version: "1.0.0" },
          });
        } else if (message.method === "tools/list") {
          reply({ tools: [{ name: "notes.search", inputSchema: { type: "object" } }] });
        } else if (message.id !== undefined) {
          reply({});
        }
      };
      await next.start();
    },
    async close() {
      live.delete(server);
      await transport?.close();
    },
  };
  return server;
}

/** Connects a DesktopExtensionMcpHost to the hub as the daemon socket would. */
function connectDesktop(hub: ExtensionMcpHub, live: Set<object>) {
  const notificationListeners = new Set<
    (notification: { method: string; params?: unknown }) => void
  >();
  const disconnectListeners = new Set<(error: Error) => void>();
  const remote: ExtensionMcpRemoteHost = {
    notify: (method, params) => {
      for (const listener of notificationListeners) listener({ method, params });
    },
  };
  const client: ServerRpcClient = {
    async call(method, rawParams) {
      const params = rawParams as Message;
      if (method === EXTENSION_MCP_HOST_ATTACH) {
        hub.attachRemoteHost(remote, params.servers as Array<typeof TARGET>);
      } else if (method === EXTENSION_MCP_HOST_SEND) {
        hub.deliverFromHost(remote, String(params.channelId), params.message);
      } else if (method === EXTENSION_MCP_HOST_CLOSED) {
        hub.closedByHost(remote, String(params.channelId));
      }
      return null as never;
    },
    onNotification: (listener) => {
      notificationListeners.add(listener);
      return () => notificationListeners.delete(listener);
    },
    onDisconnect: (listener) => {
      disconnectListeners.add(listener);
      return () => disconnectListeners.delete(listener);
    },
    close() {},
  };
  const host = new DesktopExtensionMcpHost({
    listTargets: async () => [TARGET],
    createServer: async () => createNotesServer(live),
  });
  return {
    host,
    client,
    disconnect() {
      hub.detachRemoteHost(remote);
      for (const listener of disconnectListeners) listener(new Error("closed"));
    },
  };
}

function createService(hub: ExtensionMcpHub) {
  return new McpService("/ws", false, {
    extraConfigs: () => ({
      servers: { notes: { transport: { type: "extension", ...TARGET } } },
    }),
    extensionTransports: hub,
  });
}

async function toolNames(service: McpService): Promise<string[]> {
  await service.ensureToolingCache();
  return service.toolIndexEntries().map((entry) => entry.toolName);
}

it("exposes a Desktop-hosted server only while Desktop is attached", async () => {
  const hub = new ExtensionMcpHub();
  const live = new Set<object>();
  const service = createService(hub);
  try {
    expect(await toolNames(service)).toEqual([]);

    const desktop = connectDesktop(hub, live);
    await desktop.host.attach(desktop.client);
    await expect.poll(() => toolNames(service)).toEqual(["notes.search"]);
    expect(live.size).toBe(1);

    desktop.disconnect();
    await expect.poll(() => toolNames(service)).toEqual([]);
    expect(live.size).toBe(0);
  } finally {
    await service.dispose();
  }
});

it("serves headless targets in-process when no Desktop serves them", async () => {
  const hub = new ExtensionMcpHub();
  const live = new Set<object>();
  hub.setLocalTargets([TARGET], async () => createNotesServer(live) as never);
  const service = createService(hub);
  try {
    expect(await toolNames(service)).toEqual(["notes.search"]);
    expect(live.size).toBe(1);
  } finally {
    await service.dispose();
  }
  expect(live.size).toBe(0);
});

it("rejects channel traffic from a host that does not own the channel", () => {
  const hub = new ExtensionMcpHub();
  const owner: ExtensionMcpRemoteHost = { notify: () => {} };
  const stranger: ExtensionMcpRemoteHost = { notify: () => {} };
  hub.attachRemoteHost(owner, [TARGET]);
  const opened: Message[] = [];
  owner.notify = (_method, params) => opened.push(params as Message);
  const channel = hub.open(TARGET);
  void channel.start();
  const channelId = String(opened[0]?.channelId);
  expect(() => hub.deliverFromHost(stranger, channelId, { jsonrpc: "2.0" })).toThrow(
    "Unknown extension MCP channel.",
  );
});
