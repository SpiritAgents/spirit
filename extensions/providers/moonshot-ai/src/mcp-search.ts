import { fromJsonSchema, McpServer } from "@modelcontextprotocol/server";
import type { JsonObject } from "@spiritagent/provider";

import { resolveMoonshotBaseUrl } from "./endpoints.js";

export const MOONSHOT_SEARCH_MCP_SERVER_NAME = "moonshot-search";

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
      maximum: 20,
      description: "Maximum number of results to return (default 5).",
    },
    sites: {
      type: "array",
      items: { type: "string" },
      maxItems: 5,
      description: "Restrict search to specific sites; multiple sites are combined with OR.",
    },
    time_window: {
      type: "object",
      properties: {
        start: {
          type: "string",
          description: "Start date in YYYY, YYYY-MM, or YYYY-MM-DD format.",
        },
        end: {
          type: "string",
          description: "End date in YYYY, YYYY-MM, or YYYY-MM-DD format.",
        },
      },
      description: "Restrict results to a time window.",
    },
  },
  required: ["query"],
  additionalProperties: false,
} as const;

type SearchArgs = {
  query?: unknown;
  max_results?: unknown;
  sites?: unknown;
  time_window?: unknown;
};

export async function executeMoonshotWebSearch(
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
    throw new Error("Moonshot Search requires a configured Moonshot AI provider instance.");
  }
  const query = typeof args.query === "string" ? args.query.trim() : "";
  if (!query) {
    throw new Error("query must be a non-empty string.");
  }

  const instances = await input.providerInstances.listInstances("moonshot-ai");
  let resolved: { baseUrl: string; apiKey: string } | undefined;
  for (const instance of instances) {
    const key = (
      await input.providerInstances.getCredential(instance.instanceId, "apiKey")
    )?.trim();
    if (key) {
      resolved = {
        baseUrl: resolveMoonshotBaseUrl(instance.config),
        apiKey: key,
      };
      break;
    }
  }
  if (!resolved) {
    throw new Error("No Moonshot AI instance with an API key is configured.");
  }

  const requestBody: Record<string, unknown> = {
    text_query: query,
  };
  if (typeof args.max_results === "number" && Number.isFinite(args.max_results)) {
    requestBody.limit = Math.floor(args.max_results);
  }
  if (Array.isArray(args.sites) && args.sites.length > 0) {
    requestBody.sites = args.sites.filter((item): item is string => typeof item === "string");
  }
  if (
    args.time_window &&
    typeof args.time_window === "object" &&
    !Array.isArray(args.time_window)
  ) {
    requestBody.time_window = args.time_window;
  }

  const response = await fetchImpl(`${resolved.baseUrl}/tools/search_pro`, {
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
      `Moonshot search failed (HTTP ${response.status}): ${responseText.trim() || response.statusText}`,
    );
  }

  let parsed: unknown;
  try {
    parsed = responseText ? JSON.parse(responseText) : {};
  } catch {
    parsed = { text: responseText };
  }
  const structured =
    typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : { results: parsed };

  return {
    content: [{ type: "text", text: JSON.stringify(structured) }],
    structuredContent: structured,
  };
}

export function createMoonshotSearchMcpServer(input: {
  providerInstances?: ProviderInstancesAccessor;
  fetch?: typeof globalThis.fetch;
}): McpServer {
  const server = new McpServer({
    name: MOONSHOT_SEARCH_MCP_SERVER_NAME,
    version: "1.0.0",
  });

  server.registerTool(
    "web_search",
    {
      description:
        "Search the web for up-to-date information using Moonshot Search. Returns page titles, URLs, snippets, and content.",
      inputSchema: fromJsonSchema<SearchArgs>(WEB_SEARCH_INPUT_SCHEMA as never),
      annotations: {
        readOnlyHint: true,
        openWorldHint: true,
      },
    },
    async (args: SearchArgs) => executeMoonshotWebSearch(args, input),
  );

  return server;
}
