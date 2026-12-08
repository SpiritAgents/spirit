import { fromJsonSchema, McpServer } from "@modelcontextprotocol/server";
import type { JsonObject } from "@spiritagent/provider";

import { resolveZAiBaseUrl } from "./endpoints.js";

export const Z_AI_SEARCH_MCP_SERVER_NAME = "z-ai-search";
const SPIRIT_PROVIDER_KEY = "spirit/provider";
const Z_AI_PROVIDER_ID = "z-ai";
const Z_AI_PROVIDER_SCOPE = {
  [SPIRIT_PROVIDER_KEY]: { provider: Z_AI_PROVIDER_ID },
};

function readSpiritProviderInstanceId(meta: unknown): string | undefined {
  if (typeof meta !== "object" || meta === null || Array.isArray(meta)) {
    return undefined;
  }
  const providerMeta = (meta as Record<string, unknown>)[SPIRIT_PROVIDER_KEY];
  if (typeof providerMeta !== "object" || providerMeta === null || Array.isArray(providerMeta)) {
    return undefined;
  }
  const instanceId = (providerMeta as Record<string, unknown>).instanceId;
  return typeof instanceId === "string" && instanceId.trim().length > 0
    ? instanceId.trim()
    : undefined;
}

export interface ProviderInstanceSummary {
  instanceId: string;
  provider: string;
  label?: string;
  config: JsonObject;
}

export interface ProviderInstancesAccessor {
  listInstances(providerId?: string): Promise<ProviderInstanceSummary[]>;
  getInstanceConfig(instanceId: string): Promise<JsonObject | undefined>;
  getCredential(instanceId: string, slot: string): Promise<string | undefined>;
}

const WEB_SEARCH_INPUT_SCHEMA = {
  type: "object",
  properties: {
    query: {
      type: "string",
      description: "Search query.",
    },
    max_results: {
      type: "integer",
      minimum: 1,
      maximum: 50,
      description: "Maximum number of results to return (default 10).",
    },
  },
  required: ["query"],
  additionalProperties: false,
} as const;

type SearchArgs = {
  query?: unknown;
  max_results?: unknown;
};

function normalizeSearchResponse(parsed: unknown): Record<string, unknown> {
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return { results: parsed };
  }
  const rec = parsed as Record<string, unknown>;
  const rawResults = rec.search_result;
  if (!Array.isArray(rawResults)) {
    return rec;
  }
  const results = rawResults
    .filter((item): item is Record<string, unknown> => typeof item === "object" && item !== null)
    .map((item) => ({
      ...(typeof item.title === "string" ? { title: item.title } : {}),
      ...(typeof item.link === "string" ? { url: item.link } : {}),
      ...(typeof item.media === "string" ? { site: item.media } : {}),
      ...(typeof item.publish_date === "string" ? { time: item.publish_date } : {}),
      ...(typeof item.content === "string" ? { content: item.content } : {}),
    }));
  return { results };
}

export async function executeZAiWebSearch(
  args: SearchArgs,
  input: {
    providerInstances?: ProviderInstancesAccessor;
    instanceId?: string;
    fetch?: typeof globalThis.fetch;
  },
): Promise<{
  content: Array<{ type: "text"; text: string }>;
  structuredContent: Record<string, unknown>;
}> {
  const fetchImpl = input.fetch ?? globalThis.fetch;
  if (!input.providerInstances) {
    throw new Error("Z.ai Search requires a configured Z.ai provider instance.");
  }
  const query = typeof args.query === "string" ? args.query.trim() : "";
  if (!query) {
    throw new Error("query must be a non-empty string.");
  }

  const targetInstanceId = input.instanceId?.trim() || undefined;
  const instances = await input.providerInstances.listInstances(Z_AI_PROVIDER_ID);
  const candidates = targetInstanceId
    ? instances.filter((instance) => instance.instanceId === targetInstanceId)
    : instances;
  let resolved: { baseUrl: string; apiKey: string } | undefined;
  for (const instance of candidates) {
    const key = (
      await input.providerInstances.getCredential(instance.instanceId, "apiKey")
    )?.trim();
    if (key) {
      resolved = {
        baseUrl: resolveZAiBaseUrl(instance.config),
        apiKey: key,
      };
      break;
    }
  }
  if (!resolved) {
    throw new Error(
      targetInstanceId
        ? `Z.ai instance "${targetInstanceId}" does not have an API key configured.`
        : "No Z.ai instance with an API key is configured.",
    );
  }

  const requestBody: Record<string, unknown> = {
    search_engine: "search-prime",
    search_query: query,
  };
  if (typeof args.max_results === "number" && Number.isFinite(args.max_results)) {
    requestBody.count = Math.floor(args.max_results);
  }

  const response = await fetchImpl(`${resolved.baseUrl}/web_search`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
      Authorization: `Bearer ${resolved.apiKey}`,
    },
    body: JSON.stringify(requestBody),
  });

  const responseText = await response.text();
  if (!response.ok) {
    throw new Error(
      `Z.ai search failed (HTTP ${response.status}): ${responseText.trim() || response.statusText}`,
    );
  }

  let parsed: unknown;
  try {
    parsed = responseText ? JSON.parse(responseText) : {};
  } catch {
    parsed = { text: responseText };
  }
  const structured = normalizeSearchResponse(parsed);

  return {
    content: [{ type: "text", text: JSON.stringify(structured) }],
    structuredContent: structured,
  };
}

export function createZAiSearchMcpServer(input: {
  providerInstances?: ProviderInstancesAccessor;
  fetch?: typeof globalThis.fetch;
}): McpServer {
  const server = new McpServer(
    {
      name: Z_AI_SEARCH_MCP_SERVER_NAME,
      version: "1.0.0",
    },
    {
      capabilities: {
        experimental: Z_AI_PROVIDER_SCOPE,
      },
    },
  );

  server.registerTool(
    "web_search",
    {
      description:
        "Search the web for up-to-date information using Z.ai Search. Returns page titles, URLs, and content.",
      inputSchema: fromJsonSchema<SearchArgs>(WEB_SEARCH_INPUT_SCHEMA as never),
      annotations: {
        readOnlyHint: true,
        openWorldHint: true,
      },
      _meta: Z_AI_PROVIDER_SCOPE,
    },
    async (args: SearchArgs, ctx) => {
      const instanceId = readSpiritProviderInstanceId(ctx?.mcpReq?.["_meta"]);
      return executeZAiWebSearch(args, {
        ...input,
        ...(instanceId ? { instanceId } : {}),
      });
    },
  );

  return server;
}
