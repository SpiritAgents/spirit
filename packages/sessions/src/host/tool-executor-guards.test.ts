import { describe, expect, it } from "vitest";
import { GET_DIAGNOSTICS_TOOL_NAME, TOOL_CALL_TOOL_NAME } from "@spiritagent/agent-core";

import {
  isFetchMcpResourceRequest,
  isLazyToolGatewayRequest,
  isLspDiagnosticsRequest,
  isMcpDirectToolRequest,
  type DesktopExecutableToolRequest,
} from "./tool-executor.js";

describe("DesktopToolExecutor request type guards", () => {
  const fetchResourceRequest: DesktopExecutableToolRequest = {
    kind: "fetchMcpResource",
    server: "docs",
    uri: "docs://intro",
  };
  const lazyGatewayRequest: DesktopExecutableToolRequest = {
    kind: "lazyToolGateway",
    name: TOOL_CALL_TOOL_NAME,
    argumentsJson: JSON.stringify({ provider: "mcp", server: "docs", tool: "read" }),
  };
  const mcpDirectRequest: DesktopExecutableToolRequest = {
    kind: "mcpTool",
    name: "mcp_docs_read",
    server: "docs",
    displayName: "Docs",
    toolName: "read",
    arguments: { page: 1 },
  };
  const lspDiagnosticsRequest: DesktopExecutableToolRequest = {
    name: GET_DIAGNOSTICS_TOOL_NAME,
    paths: ["src/index.ts"],
  };
  const builtInReadRequest: DesktopExecutableToolRequest = {
    name: "read_file",
    path: "README.md",
  };

  it("narrows each discriminated request variant exclusively", () => {
    expect(isFetchMcpResourceRequest(fetchResourceRequest)).toBe(true);
    expect(isLazyToolGatewayRequest(fetchResourceRequest)).toBe(false);
    expect(isMcpDirectToolRequest(fetchResourceRequest)).toBe(false);
    expect(isLspDiagnosticsRequest(fetchResourceRequest)).toBe(false);

    expect(isLazyToolGatewayRequest(lazyGatewayRequest)).toBe(true);
    expect(isFetchMcpResourceRequest(lazyGatewayRequest)).toBe(false);
    expect(isMcpDirectToolRequest(lazyGatewayRequest)).toBe(false);
    expect(isLspDiagnosticsRequest(lazyGatewayRequest)).toBe(false);

    expect(isMcpDirectToolRequest(mcpDirectRequest)).toBe(true);
    expect(isFetchMcpResourceRequest(mcpDirectRequest)).toBe(false);
    expect(isLazyToolGatewayRequest(mcpDirectRequest)).toBe(false);
    expect(isLspDiagnosticsRequest(mcpDirectRequest)).toBe(false);

    expect(isLspDiagnosticsRequest(lspDiagnosticsRequest)).toBe(true);
    expect(isFetchMcpResourceRequest(lspDiagnosticsRequest)).toBe(false);
    expect(isLazyToolGatewayRequest(lspDiagnosticsRequest)).toBe(false);
    expect(isMcpDirectToolRequest(lspDiagnosticsRequest)).toBe(false);

    expect(isFetchMcpResourceRequest(builtInReadRequest)).toBe(false);
    expect(isLazyToolGatewayRequest(builtInReadRequest)).toBe(false);
    expect(isMcpDirectToolRequest(builtInReadRequest)).toBe(false);
    expect(isLspDiagnosticsRequest(builtInReadRequest)).toBe(false);
  });

  it("rejects LSP diagnostics requests with only blank paths", () => {
    const emptyPaths: DesktopExecutableToolRequest = {
      name: GET_DIAGNOSTICS_TOOL_NAME,
      paths: ["   ", ""],
    };
    expect(isLspDiagnosticsRequest(emptyPaths)).toBe(false);
  });
});
