import type {
  SpiritExtensionContext,
  SpiritExtensionMcpServerContext,
} from "@spiritagent/extension-sdk";

import { createSpiritMcpServer, SPIRIT_MCP_SERVER_NAME } from "./mcp/spirit-mcp-server.js";

export function createSpiritExtension(_context: SpiritExtensionContext) {
  return {
    mcpServers: {
      [SPIRIT_MCP_SERVER_NAME]: (mcpContext: SpiritExtensionMcpServerContext) =>
        createSpiritMcpServer(mcpContext),
    },
    dispose(): void {},
  };
}

export function activate(context: SpiritExtensionContext) {
  return createSpiritExtension(context);
}
