import { describe, expect, it } from "vitest";

import {
  buildMcpConfigForScenario,
  defaultEvalScenarios,
  EVAL_SCENARIOS,
  resolveSelectedScenarios,
  targetedEvalScenarios,
} from "./scenarios/index.js";

describe("scenarios", () => {
  it("registers unique scenario IDs across default and targeted suites", () => {
    const ids = EVAL_SCENARIOS.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(defaultEvalScenarios().length).toBeGreaterThan(0);
    expect(targetedEvalScenarios().length).toBeGreaterThan(0);
    expect(defaultEvalScenarios().length + targetedEvalScenarios().length).toBe(
      EVAL_SCENARIOS.length,
    );
  });

  it("resolves suites and explicit scenario lists", () => {
    expect(resolveSelectedScenarios({ suite: "default" }).length).toBe(
      defaultEvalScenarios().length,
    );
    expect(resolveSelectedScenarios({ suite: "targeted" }).length).toBe(
      targetedEvalScenarios().length,
    );
    expect(resolveSelectedScenarios({ suite: "all" }).length).toBe(EVAL_SCENARIOS.length);

    const first = EVAL_SCENARIOS[0];
    expect(first).toBeDefined();
    if (first) {
      const picked = resolveSelectedScenarios({ scenarios: [first.id] });
      expect(picked.map((s) => s.id)).toEqual([first.id]);
    }
    expect(() => resolveSelectedScenarios({ scenarios: ["missing-scenario"] })).toThrow(
      /Unknown scenario/,
    );
  });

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
