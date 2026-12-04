import { McpExtensionServerUnavailableError, McpService } from "@spiritagent/agent-core";
import { expect, it } from "vitest";

import { ExtensionMcpHub } from "../src/extension-mcp-hub.js";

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

it("serves extension-hosted MCP targets in-process in Daemon and notifies on availability changes", async () => {
  const hub = new ExtensionMcpHub();
  const live = new Set<object>();
  const service = createService(hub);
  try {
    expect(await toolNames(service)).toEqual([]);

    hub.setLocalTargets([TARGET], async () => createNotesServer(live) as never);
    await expect.poll(() => toolNames(service)).toEqual(["notes.search"]);
    expect(live.size).toBe(1);

    hub.setLocalTargets([], async () => createNotesServer(live) as never);
    await expect.poll(() => toolNames(service)).toEqual([]);
  } finally {
    await service.dispose();
  }
  expect(live.size).toBe(0);
});

it("throws McpExtensionServerUnavailableError when opening an unregistered target", () => {
  const hub = new ExtensionMcpHub();
  expect(() => hub.open(TARGET)).toThrow(McpExtensionServerUnavailableError);
});
