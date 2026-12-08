import { describe, expect, it } from "vitest";

import { buildMcpConfigForScenario } from "./scenarios/index.js";

describe("scenarios", () => {
  it("builds stdio MCP server entries for declared namespaces", () => {
    const config = buildMcpConfigForScenario(
      { mcpNamespaces: ["tickets", "audit"] },
      "/tmp/mcp-state.json",
    );
    expect(Object.keys(config.servers)).toEqual(["tickets", "audit"]);
    expect(config.servers.tickets?.transport.type).toBe("stdio");
    expect(config.servers.tickets?.transport.args).toContain("--namespace");
    expect(config.servers.tickets?.transport.args).toContain("tickets");
    expect(config.servers.tickets?.transport.args).toContain("/tmp/mcp-state.json");
  });
});
