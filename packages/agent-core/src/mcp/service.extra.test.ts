import assert from "node:assert/strict";
import { test } from "vitest";

import { McpService } from "./service.js";
import { findMcpServerNameConflict } from "./config.js";

test("managed MCP servers override extension defaults with workspace priority", async () => {
  const stdio = (command: string) => ({ transport: { type: "stdio" as const, command } });
  const user = { servers: { shared: stdio("user"), personal: stdio("personal") } };
  const workspace = { servers: { shared: stdio("workspace"), local: stdio("local") } };
  const service = new McpService("/workspace", true, {
    configSource: { scopeKey: "demo", read: () => ({ user, workspace }) },
    extraConfigs: () => ({ servers: { shared: stdio("extra"), extra_only: stdio("extra") } }),
  });

  try {
    const listed = await service.listServers();
    assert.equal(service.statusSnapshot().configuredServers, 4);
    assert.deepEqual(listed.map((server) => server.name).sort(), ["local", "personal", "shared"]);
    const shared = listed.find((server) => server.name === "shared");
    assert.equal(shared?.scope, "workspace");
    assert.equal(shared?.transport.type === "stdio" && shared.transport.command, "workspace");

    assert.equal(findMcpServerNameConflict(user, workspace, "personal"), "user");
    assert.equal(findMcpServerNameConflict(user, workspace, "local"), "workspace");
    assert.equal(findMcpServerNameConflict(user, workspace, "missing"), undefined);
  } finally {
    await service.dispose();
  }
});

test("listServers logs and surfaces refresh failures instead of silently returning stale servers", async () => {
  const warnings: Array<{ message: string; data?: Record<string, unknown> }> = [];
  let shouldFail = false;

  const service = new McpService("/workspace", true, {
    configSource: {
      scopeKey: "demo",
      read: () => {
        if (shouldFail) {
          throw new Error("Failed to parse MCP config: unexpected token");
        }
        return {
          user: {
            servers: {
              demo: {
                transport: { type: "stdio", command: "node" },
              },
            },
          },
          workspace: { servers: {} },
        };
      },
    },
    logger: {
      warn(message, data) {
        warnings.push({ message, ...(data ? { data } : {}) });
      },
    },
  });

  try {
    const initial = await service.listServers();
    assert.equal(initial.length, 1);

    shouldFail = true;
    await assert.rejects(() => service.listServers(), /Failed to parse MCP config/);
    assert.equal(warnings.length, 1);
    assert.equal(warnings[0]?.message, "[mcp-service] listServers.refreshConfigFailed");
    assert.equal(warnings[0]?.data?.cachedServerCount, 1);
    assert.match(String(warnings[0]?.data?.error), /Failed to parse MCP config/);
    assert.equal(service.statusSnapshot().state, "error");
  } finally {
    await service.dispose();
  }
});

test("extraConfigs failure warns via injected logger without breaking config refresh", async () => {
  const warnings: Array<{ message: string; data?: Record<string, unknown> }> = [];

  const service = new McpService("/workspace", false, {
    extraConfigs: () => {
      throw new Error("extension hub unavailable");
    },
    logger: {
      warn(message, data) {
        warnings.push({ message, ...(data ? { data } : {}) });
      },
    },
  });

  try {
    await service.refreshConfig();
    assert.equal(warnings.length, 1);
    assert.equal(warnings[0]?.message, "[mcp-service] extraConfigs.failed");
    assert.equal(warnings[0]?.data?.error, "extension hub unavailable");
  } finally {
    await service.dispose();
  }
});

test("refreshConfig fast-paths unchanged config and re-resolves when referenced env changes", async () => {
  const envKey = "SPIRIT_MCP_REFRESH_ENV_TEST";
  const previous = process.env[envKey];
  process.env[envKey] = "secret-v1";
  const service = new McpService("/workspace", false, {
    extraConfigs: () => ({
      servers: {
        api: {
          transport: {
            type: "http",
            url: "http://127.0.0.1:9999/mcp",
            headers: { Authorization: `Bearer \${env:${envKey}}` },
          },
        },
      },
    }),
  });

  try {
    assert.equal(await service.refreshConfig(), true);
    assert.equal(await service.refreshConfig(), false);

    process.env[envKey] = "secret-v2";
    assert.equal(await service.refreshConfig(), true);
    assert.equal(await service.refreshConfig(), false);
  } finally {
    if (previous === undefined) {
      delete process.env[envKey];
    } else {
      process.env[envKey] = previous;
    }
    await service.dispose();
  }
});
