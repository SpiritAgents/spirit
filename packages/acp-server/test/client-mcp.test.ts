import type { AgentSideConnection, McpServer } from "@agentclientprotocol/sdk";
import { expect, it, vi } from "vitest";
import { ClientMcp } from "../src/client-mcp.js";

const http: McpServer = {
  name: "review",
  type: "http",
  url: "http://127.0.0.1:8080/mcp?key=private-query",
  headers: [{ name: "Authorization", value: "private-header" }],
};

it("limits HTTP consent to the approved workspace and omits secrets from the prompt", async () => {
  const requestPermission = vi
    .fn()
    .mockResolvedValueOnce({ outcome: { outcome: "selected", optionId: "allow" } })
    .mockResolvedValueOnce({ outcome: { outcome: "cancelled" } });
  const connection = { requestPermission } as unknown as AgentSideConnection;
  const mcp = new ClientMcp([http]);
  expect(await mcp.authorize(connection, "session", "/project")).toEqual({
    workspaceRoot: "/project",
    servers: [http],
  });
  await mcp.authorize(connection, "session", "/project");
  expect(requestPermission).toHaveBeenCalledTimes(1);
  expect(await mcp.authorize(connection, "session", "/other")).toBeUndefined();
  const prompts = JSON.stringify(requestPermission.mock.calls);
  expect(prompts).toContain("127.0.0.1:8080/mcp");
  expect(prompts).not.toContain("private-");
});

it("rejects ambiguous names, unsupported transports and environment interpolation before approval", () => {
  expect(() => new ClientMcp([http, http])).toThrow();
  expect(() => new ClientMcp([{ ...http, type: "sse" }])).toThrow();
  expect(
    () =>
      new ClientMcp([{ ...http, headers: [{ name: "Authorization", value: "${env:PRIVATE}" }] }]),
  ).toThrow();
});
