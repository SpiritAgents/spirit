import type { SpiritSessionKind } from "./contracts.js";

/** MCP capability and `_meta` key used by Spirit to forward caller session context to extension MCP servers. */
export const SPIRIT_SESSION_KEY = "spirit/session" as const;

/** MCP capability and `_meta` key used by Spirit for extension-controlled tool approval prompts and session grants. */
export const SPIRIT_ACCESS_KEY = "spirit/access" as const;

/** MCP JSON-RPC request sent by Spirit before prompting for approval on a `spirit/access` tool call. */
export const SPIRIT_ACCESS_RESOLVE_METHOD = "spirit/access/resolve" as const;

const VALID_SESSION_KINDS: ReadonlySet<string> = new Set<SpiritSessionKind>([
  "default",
  "subagent",
  "dream-collector",
  "automation",
  "side-chat",
]);

export interface SpiritMcpSessionContext {
  sessionId: string;
  sessionKind: SpiritSessionKind;
}

/**
 * Reads caller session context forwarded by Spirit in MCP `_meta["spirit/session"]`
 * on `tools/call` (`ctx.mcpReq._meta`) and `spirit/access/resolve` (`request.params._meta`).
 *
 * Present only for in-process `extension`-transport MCP servers whose owning extension
 * declares the `"sessions"` capability in `manifest.requestedCapabilities`.
 */
export function readSpiritSessionContext(meta: unknown): SpiritMcpSessionContext | undefined {
  if (typeof meta !== "object" || meta === null || Array.isArray(meta)) {
    return undefined;
  }
  const sessionMeta = (meta as Record<string, unknown>)[SPIRIT_SESSION_KEY];
  if (typeof sessionMeta !== "object" || sessionMeta === null || Array.isArray(sessionMeta)) {
    return undefined;
  }
  const record = sessionMeta as Record<string, unknown>;
  const sessionId = typeof record.sessionId === "string" ? record.sessionId.trim() : "";
  const sessionKind = typeof record.sessionKind === "string" ? record.sessionKind.trim() : "";
  if (!sessionId || !VALID_SESSION_KINDS.has(sessionKind)) {
    return undefined;
  }
  return {
    sessionId,
    sessionKind: sessionKind as SpiritSessionKind,
  };
}

export interface SpiritMcpAccessPathDeclaration {
  argument: string;
  access: "read";
}

/**
 * Tool-level `_meta["spirit/access"]` declaration:
 * - `{ scope, argument }`: per-resource session grant keyed by `arguments[argument]`.
 * - `{ scope, creates: true }`: creation call; asks per call and grants keys returned in result `_meta["spirit/access"].granted`.
 * - `{ perCall: true }`: asks on every call (unless bypass-approval or `spirit/access/resolve` returns `{ skip: true }`).
 * - `paths`: local file path arguments authorized with host read permissions and canonicalized before execution.
 */
export type SpiritMcpAccessDeclaration =
  | {
      scope: string;
      argument: string;
      paths?: SpiritMcpAccessPathDeclaration[];
    }
  | {
      scope: string;
      creates: true;
      paths?: SpiritMcpAccessPathDeclaration[];
    }
  | {
      perCall: true;
      paths?: SpiritMcpAccessPathDeclaration[];
    }
  | {
      paths: SpiritMcpAccessPathDeclaration[];
    };

export interface SpiritMcpAccessResolveParams {
  name: string;
  arguments: Record<string, unknown>;
  /** Resolved BCP 47 UI locale for the approval prompt (for example `"en-US"`, `"zh-Hans-CN"`). */
  locale: string;
  _meta?: Record<string, unknown>;
}

export type SpiritMcpAccessResolveResult =
  | {
      /** Skip approval and allow the call immediately (for example when the operation is a no-op). */
      skip: true;
    }
  | {
      skip?: false;
      /** Localized primary approval headline shown across Desktop, Web, CLI, ACP, and OS notifications. */
      title: string;
      /** Optional localized secondary detail body shown beneath the title. */
      body?: string;
    };
