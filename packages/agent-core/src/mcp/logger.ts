/** Narrow structured logger injected into `McpService` and its runtime helpers. */
export interface McpLogger {
  debug?(message: string, data?: Record<string, unknown>): void;
  info?(message: string, data?: Record<string, unknown>): void;
  warn?(message: string, data?: Record<string, unknown>): void;
  error?(message: string, data?: Record<string, unknown>): void;
}

export type ResolvedMcpLogger = Required<McpLogger>;

export const NOOP_MCP_LOGGER: ResolvedMcpLogger = {
  debug() {},
  info() {},
  warn() {},
  error() {},
};

export const DEFAULT_MCP_LOGGER: ResolvedMcpLogger = {
  debug() {},
  info() {},
  warn(message, data) {
    if (data !== undefined) {
      console.warn(message, data);
    } else {
      console.warn(message);
    }
  },
  error(message, data) {
    if (data !== undefined) {
      console.error(message, data);
    } else {
      console.error(message);
    }
  },
};

export function resolveMcpLogger(logger?: McpLogger): ResolvedMcpLogger {
  if (!logger) {
    return DEFAULT_MCP_LOGGER;
  }

  return {
    debug: logger.debug ? (message, data) => logger.debug?.(message, data) : NOOP_MCP_LOGGER.debug,
    info: logger.info ? (message, data) => logger.info?.(message, data) : NOOP_MCP_LOGGER.info,
    warn: logger.warn ? (message, data) => logger.warn?.(message, data) : NOOP_MCP_LOGGER.warn,
    error: logger.error ? (message, data) => logger.error?.(message, data) : NOOP_MCP_LOGGER.error,
  };
}
