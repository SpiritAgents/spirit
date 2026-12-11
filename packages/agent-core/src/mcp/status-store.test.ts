import assert from "node:assert/strict";
import { describe, expect, it } from "vitest";

import { McpServerStatusStore } from "./status-store.js";

describe("McpServerStatusStore", () => {
  it("tracks config replacement, runtime transitions, errors, and snapshot counts", () => {
    const store = new McpServerStatusStore();
    expect(store.snapshot()).toEqual({
      revision: 0,
      state: "idle",
      configuredServers: 0,
      loadedServers: 0,
      cachedTools: 0,
    });

    store.replaceConfig({
      servers: {
        beta: {
          enabled: true,
          transport: { type: "stdio", command: "beta" },
        },
        alpha: {
          enabled: false,
          transport: { type: "http", url: "http://127.0.0.1:4000/mcp" },
        },
      },
    });

    expect(store.servers().map((server) => server.name)).toEqual(["alpha", "beta"]);
    assert.equal(store.get("alpha")?.state, "disabled");
    assert.equal(store.get("beta")?.state, "idle");
    expect(store.snapshot()).toEqual({
      revision: 1,
      state: "loading",
      configuredServers: 1,
      loadedServers: 0,
      cachedTools: 0,
    });

    store.setServerState("beta", "error", { lastError: "spawn failed" });
    expect(store.snapshot()).toEqual({
      revision: 2,
      state: "error",
      configuredServers: 1,
      loadedServers: 0,
      cachedTools: 0,
      lastError: "spawn failed",
    });

    store.clearServerError("beta");
    store.setServerState("beta", "ready", { cachedTools: 4 });
    expect(store.snapshot()).toEqual({
      revision: 4,
      state: "ready",
      configuredServers: 1,
      loadedServers: 1,
      cachedTools: 4,
    });
  });
});
