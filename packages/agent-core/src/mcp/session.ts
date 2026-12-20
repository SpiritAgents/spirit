/**
 * Caller context is private to in-process extension servers whose owner declared
 * the sessions capability. User and workspace overrides lose that ownership.
 */
import type { ExtensionMcpServerOwnership } from "./spirit-ui.js";
import type { ResolvedMcpServerConfig } from "./types.js";

export const SPIRIT_SESSION_KEY = "spirit/session";

export interface ActiveMcpSessionContext {
  /** Live session identifier of the caller. */
  sessionId: string;
  /** Session kind (for example `"default"`, `"subagent"`, `"automation"`). */
  sessionKind: string;
  toolCallId?: string;
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

/**
 * Builds request `_meta` carrying `{ "spirit/session": { sessionId, sessionKind } }`.
 * Returns `undefined` when the server is not an authorized in-process extension MCP server
 * or when no valid active session context is provided.
 */
export function buildSpiritSessionCallMeta(
  server: Pick<ResolvedMcpServerConfig, "transport">,
  ownership: ExtensionMcpServerOwnership | undefined,
  activeSession: ActiveMcpSessionContext | undefined,
  callToken?: string,
): Record<string, unknown> | undefined {
  if (server.transport.type !== "extension" || ownership?.sessionContext !== true) {
    return undefined;
  }
  const sessionId = nonEmptyString(activeSession?.sessionId);
  const sessionKind = nonEmptyString(activeSession?.sessionKind);
  if (!sessionId || !sessionKind) {
    return undefined;
  }
  return {
    [SPIRIT_SESSION_KEY]: {
      sessionId,
      sessionKind,
    },
    ...(callToken ? { "spirit/sessionCall": callToken } : {}),
  };
}
