import type { SpiritSessionKind } from "./contracts.js";

/** MCP capability and `_meta` key used by Spirit to forward caller session context to extension MCP servers. */
export const SPIRIT_SESSION_KEY = "spirit/session" as const;

/** Optional tool-list metadata for a native, phase-aware progress summary. */
export const SPIRIT_TOOL_CARD_KEY = "spirit/toolCard" as const;

export type SpiritMcpToolCardPart =
  | string
  | {
      /** Dot-separated path in the tool's input arguments. */
      argument: string;
      /** Left-pad a non-negative integer with zeros to 1–8 digits. */
      minimumDigits?: number;
      labels?: never;
    }
  | {
      argument: string;
      /** Display a localized label for a zero-based integer index. */
      labels: readonly string[];
      minimumDigits?: never;
    };

export interface SpiritMcpToolCardDetail {
  when?: { argument: string; equals: string | number | boolean };
  parts: readonly SpiritMcpToolCardPart[];
}

export interface SpiritMcpToolCardHeadline {
  /** Base headline used as fallback and paired with the host's failed badge on failure. */
  default: string;
  /** Optional progressive headline while the call is running (for example "Searching"). */
  running?: string;
  /** Optional completed headline after the call succeeds (for example "Searched"). */
  succeeded?: string;
}

/**
 * A tool hosted by an extension may declare this on its own tools/list entry.
 * The host reads only the invocation's input locally. This cannot change
 * authorization, tool identity, expansion, or what the model sees.
 */
export interface SpiritMcpToolCard {
  /** Render a native media activity card with host-authorized artifact previews. */
  artifact?: "image" | "video";
  /** Built-in CRUD action verb. Required unless `headline` is declared. */
  action?: "create" | "edit" | "delete";
  /** Default phase-aware headline (typically English). Takes precedence over `action` when set. */
  headline?: SpiritMcpToolCardHeadline;
  /** Up to 16 locale variants of `headline`, keyed by BCP 47 Spirit UI locale. */
  localizedHeadlines?: Readonly<Record<string, SpiritMcpToolCardHeadline>>;
  /** First line of the first non-empty string, up to 80 characters. Required with `action`; optional with `headline`. */
  titleArguments?: readonly string[];
  /** First matching detail whose parts can all be displayed, up to 160 characters. */
  details?: readonly SpiritMcpToolCardDetail[];
  /** Up to 16 variants keyed by Spirit UI locale. The renderer selects from
   * resolved text at display time, including when reopening a saved session. */
  localizedDetails?: Readonly<Record<string, readonly SpiritMcpToolCardDetail[]>>;
  /** Dot-separated path in a successful result's structuredContent, used if no input detail matched. */
  resultDetail?: string;
}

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

/** Opt extension tools into the initial Code Mode catalog. */
export const SPIRIT_CODE_MODE_KEY = "spirit/codeMode" as const;

/** Keep execution-only authorization separate from the stable caller identity used at approval. */
export function readSpiritSessionCallToken(meta: unknown): string | undefined {
  if (!meta || typeof meta !== "object") return undefined;
  const token = (meta as Record<string, unknown>)["spirit/sessionCall"];
  return typeof token === "string" && token ? token : undefined;
}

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
      /** Resolve sensitive calls even in bypass mode, so the server can require confirmation. */
      resolveInBypass?: true;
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

/**
 * Reads the opaque token returned by this server during access resolution.
 * A call that did not require a preview, such as an approval bypass, has no token.
 */
export function readSpiritApprovalToken(meta: unknown): string | undefined {
  if (!meta || typeof meta !== "object" || Array.isArray(meta)) return undefined;
  const access = (meta as Record<string, unknown>)[SPIRIT_ACCESS_KEY];
  if (!access || typeof access !== "object" || Array.isArray(access)) return undefined;
  const token = (access as Record<string, unknown>).approvalToken;
  return typeof token === "string" && token.trim() ? token : undefined;
}

export type SpiritMcpAccessResolveResult =
  | {
      /** Skip approval and allow the call immediately (for example when the operation is a no-op). */
      skip: true;
    }
  | {
      skip?: false;
      /** Sensitive operations can require explicit approval regardless of the current level. */
      requireConfirmation?: true;
      /** Localized primary approval headline shown across Desktop, Web, CLI, ACP, and OS notifications. */
      title: string;
      /** Verbatim content being approved, displayed above the secondary detail. */
      primaryText?: string;
      /** Optional localized secondary detail body shown beneath the title. */
      body?: string;
      /** Approval level the new resource will use. This is display metadata only. */
      requestedApprovalLevel?: "default" | "bypass-approval";
      /** Concise localized text for system notifications, where the detail may be too long. */
      notificationBody?: string;
      /**
       * Opaque, non-empty value echoed only to this server on the corresponding
       * tools/call in _meta["spirit/access"].approvalToken. Check it before
       * applying changes that depend on mutable state shown during approval.
       */
      approvalToken?: string;
    };
