import { fromJsonSchema, McpServer } from "@modelcontextprotocol/server";
import type { JsonObject } from "@spiritagent/provider";

import { resolveKimiCodeBaseUrl } from "./endpoints.js";

export const KIMI_CODE_SEARCH_MCP_SERVER_NAME = "kimi-code-search";
const SPIRIT_PROVIDER_KEY = "spirit/provider";
const KIMI_CODE_PROVIDER_ID = "kimi-code";
const KIMI_CODE_PROVIDER_SCOPE = {
  [SPIRIT_PROVIDER_KEY]: { provider: KIMI_CODE_PROVIDER_ID },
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
  },
  required: ["query"],
  additionalProperties: false,
} as const;

type SearchArgs = {
  query?: unknown;
};

function normalizeSearchResponse(parsed: unknown): Record<string, unknown> {
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return { results: parsed };
  }
  const rec = parsed as Record<string, unknown>;
  const rawResults = rec.search_results;
  if (!Array.isArray(rawResults)) {
    return rec;
  }
  const results = rawResults
    .filter((item): item is Record<string, unknown> => typeof item === "object" && item !== null)
    .map((item) => ({
      ...(typeof item.title === "string" ? { title: item.title } : {}),
      ...(typeof item.url === "string" ? { url: item.url } : {}),
      ...(typeof item.site_name === "string" ? { site: item.site_name } : {}),
      ...(typeof item.date === "string" ? { time: item.date } : {}),
      ...(typeof item.snippet === "string" ? { snippet: item.snippet } : {}),
      ...(typeof item.content === "string" ? { content: item.content } : {}),
    }));
  return { results };
}

export async function executeKimiCodeWebSearch(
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
    throw new Error("Kimi Code Search requires a configured Kimi Code provider instance.");
  }
  const query = typeof args.query === "string" ? args.query.trim() : "";
  if (!query) {
    throw new Error("query must be a non-empty string.");
  }

  const targetInstanceId = input.instanceId?.trim() || undefined;
  const instances = await input.providerInstances.listInstances(KIMI_CODE_PROVIDER_ID);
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
        baseUrl: resolveKimiCodeBaseUrl(instance.config),
        apiKey: key,
      };
      break;
    }
  }
  if (!resolved) {
    throw new Error(
      targetInstanceId
        ? `Kimi Code instance "${targetInstanceId}" does not have an API key configured.`
        : "No Kimi Code instance with an API key is configured.",
    );
  }

  const response = await fetchImpl(`${resolved.baseUrl}/search`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
      Authorization: `Bearer ${resolved.apiKey}`,
    },
    body: JSON.stringify({ text_query: query }),
  });

  const responseText = await response.text();
  if (!response.ok) {
    throw new Error(
      `Kimi Code search failed (HTTP ${response.status}): ${responseText.trim() || response.statusText}`,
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

export function createKimiCodeSearchMcpServer(input: {
  providerInstances?: ProviderInstancesAccessor;
  fetch?: typeof globalThis.fetch;
}): McpServer {
  const server = new McpServer(
    {
      name: KIMI_CODE_SEARCH_MCP_SERVER_NAME,
      version: "1.0.0",
    },
    {
      capabilities: {
        experimental: KIMI_CODE_PROVIDER_SCOPE,
      },
    },
  );

  server.registerTool(
    "web_search",
    {
      description:
        "Search the web for up-to-date information using Kimi Code Search. Returns page titles, URLs, snippets, and content.",
      inputSchema: fromJsonSchema<SearchArgs>(WEB_SEARCH_INPUT_SCHEMA as never),
      annotations: {
        readOnlyHint: true,
        openWorldHint: true,
      },
      _meta: KIMI_CODE_PROVIDER_SCOPE,
    },
    async (args: SearchArgs, ctx) => {
      const instanceId = readSpiritProviderInstanceId(ctx?.mcpReq?.["_meta"]);
      return executeKimiCodeWebSearch(args, {
        ...input,
        ...(instanceId ? { instanceId } : {}),
      });
    },
  );

  return server;
}
