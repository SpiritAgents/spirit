import { fileURLToPath } from "node:url";
import { expect, it, onTestFinished } from "vitest";
import { McpService } from "./service.js";

const fixture = fileURLToPath(new URL("./test-fixtures/pool-test-server.mjs", import.meta.url));

function grant(tag: string) {
  return {
    servers: {
      editor: {
        transport: {
          type: "stdio" as const,
          command: process.execPath,
          args: [fixture],
          env: { POOL_TAG: tag },
        },
      },
    },
  };
}

it("isolates equal server names across concurrent grants, including no-workspace sessions", async () => {
  const first = new McpService(process.cwd(), false);
  const second = new McpService(process.cwd(), false);
  onTestFinished(async () => {
    await Promise.all([first.dispose(), second.dispose()]);
  });
  const release = first.bindTurnServers(grant("first"));
  second.bindTurnServers(grant("second"));
  await Promise.all([first.ensureToolingCache(), second.ensureToolingCache()]);
  expect(await first.listServers()).toEqual([]);
  expect(first.toolIndexEntries().some((entry) => entry.toolName === "ping_info")).toBe(true);
  const ping = async (service: McpService) => {
    const output = (await service.callTool("editor", "ping_info", "{}")) as {
      content: { text: string }[];
    };
    return JSON.parse(output.content[0]!.text).envTag;
  };
  expect(await ping(first)).toBe("first");
  expect(await ping(second)).toBe("second");
  release();
  expect(first.toolIndexEntries()).toEqual([]);
  await expect(ping(first)).rejects.toThrow("Unknown MCP server");
  expect(first.pooledConnectionCount()).toBe(0);
  expect(await ping(second)).toBe("second");
  first.bindTurnServers(grant("third"));
  release();
  await first.waitForInitialToolingCache();
  expect(await ping(first)).toBe("third");
});

it("does not let delayed discovery restore a revoked command", async () => {
  let resume!: () => void;
  const gate = new Promise<void>((resolve) => {
    resume = resolve;
  });
  const service = new McpService(process.cwd(), true, {
    extraConfigs: async () => {
      await gate;
      return { servers: {} };
    },
  });
  onTestFinished(() => service.dispose());
  const release = service.bindTurnServers(grant("expired"));
  const discovery = service.ensureToolingCache();
  release();
  resume();
  await discovery;
  expect(service.toolIndexEntries()).toEqual([]);
  expect(service.pooledConnectionCount()).toBe(0);
});
