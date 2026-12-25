/**
 * `spirit/access`: an MCP extension for extension-controlled tool approvals and session grants.
 *
 * A tool declares `_meta["spirit/access"]`:
 * - `{ scope, argument }`: the call operates on an existing resource keyed by that string
 *   argument (for example a browser tab id). The first call on a key asks the person; once
 *   approved, every tool of the server on that key runs without further approval for the
 *   session.
 * - `{ scope, creates: true }`: the call creates a resource and is approved per call. Keys the
 *   result reports in `_meta["spirit/access"].granted` are granted to the session.
 * - `{ perCall: true }`: every call requires approval (unless bypass-approval or
 *   `spirit/access/resolve` returns `{ skip: true }`).
 * - `paths: [{ argument, access: "read" }]`: string or string-array arguments that are local
 *   file paths. Spirit authorizes them like `read_file` and forwards canonical absolute paths.
 *
 * Before asking, Spirit sends `spirit/access/resolve` with `{ name, arguments, locale }` (and
 * optional `_meta["spirit/session"]` when authorized); the server answers either `{ skip: true }`
 * to allow without prompting, `{ title, body? }` with localized approval copy, or an error when
 * the request is invalid, which fails the call without asking.
 */
import { isRecord } from "../json-guards.js";

export const SPIRIT_ACCESS_KEY = "spirit/access";
export const SPIRIT_ACCESS_RESOLVE_METHOD = "spirit/access/resolve";

export interface McpToolAccessPath {
  argument: string;
  access: "read";
}

export type McpToolAccessGrant =
  | { kind: "resource"; scope: string; argument: string }
  | { kind: "create"; scope: string }
  | { kind: "per-call"; resolveInBypass?: true };

export interface McpToolAccess {
  /** Approval granularity; omitted when only `paths` authorization is declared. */
  grant?: McpToolAccessGrant;
  paths: McpToolAccessPath[];
}

export type McpAccessResolveResult =
  | { skip: true }
  | {
      skip: false;
      requireConfirmation?: true;
      title: string;
      primaryText?: string;
      body?: string;
      requestedApprovalLevel?: "default" | "bypass-approval";
      notificationBody?: string;
      approvalToken?: string;
    };

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

/** Parses a tool's `_meta["spirit/access"]`; malformed declarations are ignored. */
export function parseMcpToolAccessMeta(meta: unknown): McpToolAccess | undefined {
  if (!isRecord(meta) || !isRecord(meta[SPIRIT_ACCESS_KEY])) {
    return undefined;
  }
  const raw = meta[SPIRIT_ACCESS_KEY] as Record<string, unknown>;
  const scope = nonEmptyString(raw.scope);
  const argument = nonEmptyString(raw.argument);
  const creates = raw.creates === true;
  const perCall = raw.perCall === true;
  const paths: McpToolAccessPath[] = Array.isArray(raw.paths)
    ? raw.paths.flatMap((entry) => {
        if (!isRecord(entry)) return [];
        const pathArgument = nonEmptyString(entry.argument);
        return pathArgument && entry.access === "read"
          ? [{ argument: pathArgument, access: "read" as const }]
          : [];
      })
    : [];

  let grant: McpToolAccessGrant | undefined;
  if (perCall) {
    // `perCall` cannot be combined with resource-grant fields.
    if (scope !== undefined || argument !== undefined || creates) {
      return undefined;
    }
    grant = {
      kind: "per-call",
      ...(raw.resolveInBypass === true ? { resolveInBypass: true } : {}),
    };
  } else if (scope !== undefined || argument !== undefined || creates) {
    // A scoped declaration needs `scope` plus exactly one of `argument` or `creates`.
    if (scope === undefined || (argument !== undefined) === creates) {
      return undefined;
    }
    grant = creates ? { kind: "create", scope } : { kind: "resource", scope, argument: argument! };
  }

  if (!grant && paths.length === 0) {
    return undefined;
  }
  return {
    ...(grant ? { grant } : {}),
    paths,
  };
}

/** Keys a `creates` tool reports in its result `_meta["spirit/access"].granted`. */
export function grantedAccessKeysFromResult(result: unknown): string[] {
  const meta = isRecord(result) ? result["_meta"] : undefined;
  if (!isRecord(meta)) return [];
  const access = meta[SPIRIT_ACCESS_KEY];
  if (!isRecord(access) || !Array.isArray(access.granted)) return [];
  return access.granted.filter((key): key is string => typeof key === "string" && key.length > 0);
}

/**
 * Resource grants of one session tree. A subagent shares its root session's grants, so a
 * delegated task does not ask again for a resource its parent was allowed to use.
 */
export class McpAccessGrants {
  private readonly grants = new Set<string>();

  private static keyOf(server: string, scope: string, key: string): string {
    return `${server}\u0000${scope}\u0000${key}`;
  }

  has(server: string, scope: string, key: string): boolean {
    return this.grants.has(McpAccessGrants.keyOf(server, scope, key));
  }

  add(server: string, scope: string, key: string): void {
    this.grants.add(McpAccessGrants.keyOf(server, scope, key));
  }
}

/** Per-call access context handed from authorization to execution. */
export interface McpAccessCallContext {
  grants: McpAccessGrants;
  /** Kept off the serializable tool request and all model-visible data. */
  resolution?: McpAccessResolveResult;
  /** Canonical paths authorized for `paths` arguments, keyed by argument name. */
  resolvedPaths?: Record<string, string | string[]>;
}
