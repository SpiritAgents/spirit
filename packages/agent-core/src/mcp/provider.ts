/**
 * `spirit/provider`: an MCP extension for scoping servers/tools to a specific provider
 * and passing the active provider instance context on `tools/call`.
 *
 * Declaration:
 * - Server-level default: `serverCapabilities.experimental["spirit/provider"] = { provider: "<providerId>" }`
 *   Applies to every tool and resource on the server unless overridden on a tool, and hides
 *   non-matching servers (including error-state entries) from `<mcp_catalog>`.
 * - Tool-level override: `tool._meta["spirit/provider"] = { provider: "<providerId>" }`
 *   Applies to that tool.
 *
 * Ownership binding:
 * - For extension-contributed MCP servers, the host stamps the server's owning `extensionId`
 *   onto the parsed scope, so the active session must match BOTH `(extensionId, providerId)`.
 * - For user/workspace MCP servers without extension ownership, only `providerId` is matched.
 *
 * Call context:
 * - On `tools/call`, when a scoped tool runs against an MCP server owned by the active
 *   provider's extension and the active session has an `instanceId`, the client attaches
 *   `_meta["spirit/provider"] = { instanceId }` so multi-instance providers resolve the
 *   active instance's credentials and endpoint.
 */
export const SPIRIT_PROVIDER_KEY = "spirit/provider";

export interface McpProviderScope {
  /** Provider contribution id declared by the server or tool (for example `"example-provider"`). */
  provider: string;
  /**
   * Owning extension id stamped by the host for extension-contributed MCP servers.
   * When present, the active session must match both `extensionId` and `providerId`.
   */
  extensionId?: string;
}

export interface ActiveMcpProviderContext {
  /** Owning extension id of the active provider (for example `"built-in/example-provider"`). */
  extensionId: string;
  /** Provider contribution id of the active provider (for example `"example-provider"`). */
  providerId: string;
  /** Configured provider instance id of the active session. */
  instanceId?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

/** Parses a `spirit/provider` declaration object; malformed values are ignored. */
export function parseMcpProviderScope(
  value: unknown,
  ownerExtensionId?: string,
): McpProviderScope | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const provider = nonEmptyString(value.provider);
  if (!provider) {
    return undefined;
  }
  const normalizedOwner = nonEmptyString(ownerExtensionId);
  return {
    provider,
    ...(normalizedOwner ? { extensionId: normalizedOwner } : {}),
  };
}

/** Parses `serverCapabilities.experimental["spirit/provider"]`. */
export function parseMcpServerProviderScope(
  capabilities: { experimental?: Record<string, unknown> | undefined } | undefined,
  ownerExtensionId?: string,
): McpProviderScope | undefined {
  if (!capabilities || !isRecord(capabilities.experimental)) {
    return undefined;
  }
  return parseMcpProviderScope(capabilities.experimental[SPIRIT_PROVIDER_KEY], ownerExtensionId);
}

/** Parses a tool's `_meta["spirit/provider"]`. */
export function parseMcpToolProviderScope(
  meta: unknown,
  ownerExtensionId?: string,
): McpProviderScope | undefined {
  if (!isRecord(meta)) {
    return undefined;
  }
  return parseMcpProviderScope(meta[SPIRIT_PROVIDER_KEY], ownerExtensionId);
}

/** Returns true when a tool/resource/server with `scope` is visible to `activeProvider`. */
export function matchesMcpProviderScope(
  scope: McpProviderScope | undefined,
  activeProvider: ActiveMcpProviderContext | undefined,
): boolean {
  if (!scope) {
    return true;
  }
  if (!activeProvider) {
    return false;
  }
  if (scope.extensionId !== undefined && scope.extensionId !== activeProvider.extensionId) {
    return false;
  }
  return scope.provider === activeProvider.providerId;
}

/**
 * Builds request `_meta` carrying `{ "spirit/provider": { instanceId } }` for a `tools/call`.
 * Only emitted when the tool/server opted into `spirit/provider`, matches the active provider,
 * and belongs to the active provider's owning extension so internal instance ids are never
 * forwarded to unrelated or external MCP servers.
 */
export function buildSpiritProviderCallMeta(
  scope: McpProviderScope | undefined,
  activeProvider: ActiveMcpProviderContext | undefined,
  serverOwnerExtensionId?: string,
): Record<string, unknown> | undefined {
  if (!scope || !activeProvider || !matchesMcpProviderScope(scope, activeProvider)) {
    return undefined;
  }
  const owner = nonEmptyString(serverOwnerExtensionId);
  const instanceId = nonEmptyString(activeProvider.instanceId);
  if (!owner || owner !== activeProvider.extensionId || !instanceId) {
    return undefined;
  }
  return {
    [SPIRIT_PROVIDER_KEY]: {
      instanceId,
    },
  };
}
