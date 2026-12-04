import { fromJsonSchema, McpServer } from "@modelcontextprotocol/server";
import type { JsonObject } from "@spiritagent/provider";

import { resolveZhipuAiBaseUrl } from "./endpoints.js";

export const ZHIPU_AI_SEARCH_MCP_SERVER_NAME = "zhipu-ai-search";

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

export async function executeZhipuAiWebSearch(
  args: SearchArgs,
  input: {
    providerInstances?: ProviderInstancesAccessor;
    fetch?: typeof globalThis.fetch;
  },
): Promise<{
  content: Array<{ type: "text"; text: string }>;
  structuredContent: Record<string, unknown>;
}> {
  const fetchImpl = input.fetch ?? globalThis.fetch;
  if (!input.providerInstances) {
    throw new Error("Zhipu AI Search requires a configured Zhipu AI provider instance.");
  }
  const query = typeof args.query === "string" ? args.query.trim() : "";
  if (!query) {
    throw new Error("query must be a non-empty string.");
  }

  const instances = await input.providerInstances.listInstances("zhipu-ai");
  let resolved: { baseUrl: string; apiKey: string } | undefined;
  for (const instance of instances) {
    const key = (
      await input.providerInstances.getCredential(instance.instanceId, "apiKey")
    )?.trim();
    if (key) {
      resolved = {
        baseUrl: resolveZhipuAiBaseUrl(instance.config),
        apiKey: key,
      };
      break;
    }
  }
  if (!resolved) {
    throw new Error("No Zhipu AI instance with an API key is configured.");
  }

  const requestBody: Record<string, unknown> = {
    search_engine: "search_std",
    search_intent: false,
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
      `Zhipu AI search failed (HTTP ${response.status}): ${responseText.trim() || response.statusText}`,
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

export function createZhipuAiSearchMcpServer(input: {
  providerInstances?: ProviderInstancesAccessor;
  fetch?: typeof globalThis.fetch;
}): McpServer {
  const server = new McpServer({
    name: ZHIPU_AI_SEARCH_MCP_SERVER_NAME,
    version: "1.0.0",
  });

  server.registerTool(
    "web_search",
    {
      description:
        "Search the web for up-to-date information using Zhipu AI Search. Returns page titles, URLs, and content.",
      inputSchema: fromJsonSchema<SearchArgs>(WEB_SEARCH_INPUT_SCHEMA as never),
      annotations: {
        readOnlyHint: true,
        openWorldHint: true,
      },
    },
    async (args: SearchArgs) => executeZhipuAiWebSearch(args, input),
  );

  return server;
}
