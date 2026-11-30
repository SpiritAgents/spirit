export class McpConfigError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "McpConfigError";
  }
}

export class McpConnectionError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "McpConnectionError";
  }
}

export class McpAppToolApprovalRequiredError extends Error {
  readonly code = "mcp.appToolApprovalRequired";
  readonly server: string;
  readonly toolName: string;
  /** Display names the server advertises, so approval prompts can show them. */
  readonly serverTitle?: string;
  readonly toolTitle?: string;

  constructor(
    server: string,
    toolName: string,
    titles?: { serverTitle?: string; toolTitle?: string },
  ) {
    super(`MCP App tool call requires user approval: ${server}/${toolName}`);
    this.name = "McpAppToolApprovalRequiredError";
    this.server = server;
    this.toolName = toolName;
    if (titles?.serverTitle) {
      this.serverTitle = titles.serverTitle;
    }
    if (titles?.toolTitle) {
      this.toolTitle = titles.toolTitle;
    }
  }
}
