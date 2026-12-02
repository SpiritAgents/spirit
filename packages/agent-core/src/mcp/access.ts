/**
 * `spirit/access`: an MCP extension for resources a person approves once per session.
 *
 * A tool declares `_meta["spirit/access"]`:
 * - `{ scope, argument }`: the call operates on an existing resource keyed by that string
 *   argument (for example a browser tab id). The first call on a key asks the person; once
 *   approved, every tool of the server on that key runs without further approval for the
 *   session.
 * - `{ scope, creates: true }`: the call creates a resource and is approved per call. Keys the
 *   result reports in `_meta["spirit/access"].granted` are granted to the session.
 * - `paths: [{ argument, access: "read" }]`: string or string-array arguments that are local
 *   file paths. Spirit authorizes them like `read_file` and forwards canonical absolute paths.
 *
 * Before asking, Spirit sends `spirit/access/resolve` with `{ name, arguments }`; the server
 * answers `{ subject }`, the short text shown in the approval ("Allow Spirit to use {subject}?"),
 * or an error when the resource does not exist.
 */
export const SPIRIT_ACCESS_KEY = "spirit/access";
export const SPIRIT_ACCESS_RESOLVE_METHOD = "spirit/access/resolve";

export interface McpToolAccessPath {
  argument: string;
  access: "read";
}

export interface McpToolAccess {
  scope?: string;
  /** Argument holding the key of an existing resource. */
  argument?: string;
  /** The call creates a resource; approved per call. */
  creates?: boolean;
  paths: McpToolAccessPath[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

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
  const paths: McpToolAccessPath[] = Array.isArray(raw.paths)
    ? raw.paths.flatMap((entry) => {
        if (!isRecord(entry)) return [];
        const pathArgument = nonEmptyString(entry.argument);
        return pathArgument && entry.access === "read"
          ? [{ argument: pathArgument, access: "read" as const }]
          : [];
      })
    : [];
  const scoped = scope !== undefined && (argument !== undefined) !== creates;
  if (!scoped && paths.length === 0) {
    return undefined;
  }
  return {
    ...(scoped ? { scope } : {}),
    ...(scoped && argument ? { argument } : {}),
    ...(scoped && creates ? { creates: true } : {}),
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
  /** Canonical paths authorized for `paths` arguments, keyed by argument name. */
  resolvedPaths?: Record<string, string | string[]>;
}
