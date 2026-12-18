import { asRecord, readNonEmptyString, stripTrailingSlashes } from "./helpers.js";
import {
  providerScope,
  readProviderCallInstanceId,
  SPIRIT_PROVIDER_KEY,
  type ProviderInstancesAccessor,
  type ProviderInstanceSummary,
  type ProviderScopeMeta,
} from "./mcp-contract.js";
import type { LocalizedToolCardHeadlines, ToolCardHeadlineCopy } from "./tool-card.js";
import type { JsonObject } from "./types.js";

const SPIRIT_TOOL_CARD_KEY = "spirit/toolCard" as const;

export interface ProviderWebSearchToolCardMeta {
  readonly headline: ToolCardHeadlineCopy;
  readonly localizedHeadlines?: Readonly<LocalizedToolCardHeadlines>;
  readonly titleArguments?: readonly string[];
}

export const DEFAULT_WEB_SEARCH_TOOL_CARD: ProviderWebSearchToolCardMeta = {
  headline: { default: "Search", running: "Searching", succeeded: "Searched" },
  localizedHeadlines: {
    "en-US": { default: "Search", running: "Searching", succeeded: "Searched" },
    "zh-Hans-CN": { default: "搜索" },
    "zh-Hant-TW": { default: "搜尋" },
    ja: { default: "検索", running: "検索中", succeeded: "検索完了" },
    ko: { default: "검색", running: "검색 중", succeeded: "검색됨" },
    de: { default: "Suchen", running: "Suche", succeeded: "Durchsucht" },
    fr: { default: "Rechercher", running: "Recherche", succeeded: "Recherché" },
    es: { default: "Buscar", running: "Buscando", succeeded: "Buscado" },
    "pt-BR": { default: "Pesquisar", running: "Pesquisando", succeeded: "Pesquisado" },
    ru: { default: "Поиск", running: "Поиск", succeeded: "Поиск завершён" },
    ar: { default: "بحث", running: "جارٍ البحث", succeeded: "تم البحث" },
  },
  titleArguments: ["query"],
};

export {
  providerScope,
  readProviderCallInstanceId,
  SPIRIT_PROVIDER_KEY,
  type ProviderInstancesAccessor,
  type ProviderInstanceSummary,
  type ProviderScopeMeta,
};

export interface ProviderWebSearchToolResult {
  content: Array<{ type: "text"; text: string }>;
  structuredContent: Record<string, unknown>;
}

export interface McpToolCallContextLike {
  mcpReq?: Record<string, unknown>;
}

export interface ResolvedProviderInstanceCredential {
  instance: ProviderInstanceSummary;
  credential: string;
}

/**
 * Resolves a configured provider instance (targeting `instanceId` when supplied) that has a
 * non-empty credential in `credentialSlot` (default `"apiKey"`).
 */
export async function resolveProviderInstanceWithCredential(options: {
  providerInstances: ProviderInstancesAccessor | undefined;
  providerId: string;
  providerLabel?: string;
  instanceId?: string;
  credentialSlot?: string;
}): Promise<ResolvedProviderInstanceCredential> {
  const label = options.providerLabel ?? options.providerId;
  const slot = options.credentialSlot ?? "apiKey";
  if (!options.providerInstances) {
    throw new Error(`${label} requires a configured ${label} provider instance.`);
  }

  const targetInstanceId = readNonEmptyString(options.instanceId);
  const instances = await options.providerInstances.listInstances(options.providerId);
  const candidates = targetInstanceId
    ? instances.filter((instance) => instance.instanceId === targetInstanceId)
    : instances;

  for (const instance of candidates) {
    const credential = (
      await options.providerInstances.getCredential(instance.instanceId, slot)
    )?.trim();
    if (credential) {
      return { instance, credential };
    }
  }

  throw new Error(
    targetInstanceId
      ? `${label} instance "${targetInstanceId}" does not have an API key configured.`
      : `No ${label} instance with an API key is configured.`,
  );
}

export interface ProviderWebSearchConfig {
  providerId: string;
  providerLabel?: string;
  credentialSlot?: string;
  resolveBaseUrl: (config: JsonObject) => string;
  endpointPath: string;
  buildRequestBody: (
    query: string,
    args: Record<string, unknown>,
    instance: ProviderInstanceSummary,
  ) => Record<string, unknown>;
  buildHeaders?: (
    credential: string,
    instance: ProviderInstanceSummary,
  ) => Record<string, string | undefined>;
  normalizeResponse?: (parsed: unknown) => Record<string, unknown>;
}

export interface ExecuteProviderWebSearchInput {
  providerInstances?: ProviderInstancesAccessor;
  instanceId?: string;
  fetch?: typeof globalThis.fetch;
}

/**
 * Executes a provider-scoped web search POST request using the active (or first configured)
 * provider instance's endpoint and credentials, returning an MCP tool result payload.
 */
export async function executeProviderWebSearch(
  config: ProviderWebSearchConfig,
  args: Record<string, unknown>,
  input: ExecuteProviderWebSearchInput,
): Promise<ProviderWebSearchToolResult> {
  const label = config.providerLabel ?? config.providerId;
  const fetchImpl = input.fetch ?? globalThis.fetch;

  const query = readNonEmptyString(args.query);
  if (!query) {
    throw new Error("query must be a non-empty string.");
  }

  const { instance, credential } = await resolveProviderInstanceWithCredential({
    providerInstances: input.providerInstances,
    providerId: config.providerId,
    providerLabel: label,
    ...(input.instanceId !== undefined ? { instanceId: input.instanceId } : {}),
    ...(config.credentialSlot !== undefined ? { credentialSlot: config.credentialSlot } : {}),
  });

  const baseUrl = stripTrailingSlashes(config.resolveBaseUrl(instance.config));
  const pathSuffix = config.endpointPath.startsWith("/")
    ? config.endpointPath
    : `/${config.endpointPath}`;
  const requestBody = config.buildRequestBody(query, args, instance);
  const headers = new Headers({
    "content-type": "application/json",
    accept: "application/json",
    authorization: `Bearer ${credential}`,
  });
  const customHeaders = config.buildHeaders?.(credential, instance);
  if (customHeaders) {
    for (const [key, value] of Object.entries(customHeaders)) {
      if (value === undefined) {
        headers.delete(key);
      } else {
        headers.set(key, value);
      }
    }
  }

  const response = await fetchImpl(`${baseUrl}${pathSuffix}`, {
    method: "POST",
    headers,
    body: JSON.stringify(requestBody),
  });

  const responseText = await response.text();
  if (!response.ok) {
    throw new Error(
      `${label} search failed (HTTP ${response.status}): ${responseText.trim() || response.statusText}`,
    );
  }

  let parsed: unknown;
  try {
    parsed = responseText ? JSON.parse(responseText) : {};
  } catch {
    parsed = { text: responseText };
  }

  const structured = config.normalizeResponse
    ? config.normalizeResponse(parsed)
    : (asRecord(parsed) ?? { results: parsed });

  return {
    content: [{ type: "text", text: JSON.stringify(structured) }],
    structuredContent: structured,
  };
}

export interface ProviderWebSearchServerRegistration {
  readonly serverInfo: { readonly name: string; readonly version: string };
  readonly serverOptions: {
    readonly capabilities: { readonly experimental: ProviderScopeMeta };
  };
  readonly toolName: string;
  readonly toolConfig: {
    readonly description: string;
    readonly inputSchema: JsonObject;
    readonly annotations: {
      readonly readOnlyHint: true;
      readonly openWorldHint: true;
    };
    readonly _meta: ProviderScopeMeta & {
      readonly [SPIRIT_TOOL_CARD_KEY]: ProviderWebSearchToolCardMeta;
    };
  };
  readonly handler: (
    args: Record<string, unknown>,
    ctx?: McpToolCallContextLike,
  ) => Promise<ProviderWebSearchToolResult>;
}

export interface CreateProviderWebSearchMcpServerOptions<TServer>
  extends ProviderWebSearchConfig, ExecuteProviderWebSearchInput {
  serverName: string;
  version?: string;
  toolName?: string;
  description: string;
  inputSchema: JsonObject;
  /** Optional `spirit/toolCard` metadata override; defaults to localized native Search headlines. */
  toolCard?: ProviderWebSearchToolCardMeta;
  /**
   * Optional override for executing the search; defaults to `executeProviderWebSearch`.
   */
  execute?: (
    args: Record<string, unknown>,
    input: ExecuteProviderWebSearchInput,
  ) => Promise<ProviderWebSearchToolResult>;
  createServer: (registration: ProviderWebSearchServerRegistration) => TServer;
}

/**
 * Builds a provider-scoped MCP web search server registration (with `spirit/provider` server
 * capability, tool `_meta`, and automatic `_meta["spirit/provider"].instanceId` extraction)
 * without coupling `@spiritagent/provider` to `@modelcontextprotocol/server` at runtime.
 */
export function createProviderWebSearchMcpServer<TServer>(
  options: CreateProviderWebSearchMcpServerOptions<TServer>,
): TServer {
  const scope = providerScope(options.providerId);
  const runSearch =
    options.execute ??
    ((args: Record<string, unknown>, input: ExecuteProviderWebSearchInput) =>
      executeProviderWebSearch(options, args, input));

  return options.createServer({
    serverInfo: {
      name: options.serverName,
      version: options.version ?? "1.0.0",
    },
    serverOptions: {
      capabilities: {
        experimental: scope,
      },
    },
    toolName: options.toolName ?? "web_search",
    toolConfig: {
      description: options.description,
      inputSchema: options.inputSchema,
      annotations: {
        readOnlyHint: true,
        openWorldHint: true,
      },
      _meta: {
        ...scope,
        [SPIRIT_TOOL_CARD_KEY]: options.toolCard ?? DEFAULT_WEB_SEARCH_TOOL_CARD,
      },
    },
    handler: async (args, ctx) => {
      const instanceId = readProviderCallInstanceId(ctx?.mcpReq?.["_meta"]) ?? options.instanceId;
      return runSearch(args, {
        ...(options.providerInstances !== undefined
          ? { providerInstances: options.providerInstances }
          : {}),
        ...(options.fetch !== undefined ? { fetch: options.fetch } : {}),
        ...(instanceId !== undefined ? { instanceId } : {}),
      });
    },
  });
}
