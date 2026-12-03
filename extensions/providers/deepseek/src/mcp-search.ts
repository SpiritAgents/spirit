import { fromJsonSchema, McpServer } from "@modelcontextprotocol/server";
import type { JsonObject } from "@spiritagent/provider";

import { resolveDeepSeekOpenAiBaseUrl } from "./migrate.js";

export const DEEPSEEK_SEARCH_MCP_SERVER_NAME = "deepseek-search";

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
    ori_question: {
      type: "string",
      description:
        "Original user question that triggered the search, improves query understanding.",
    },
    localization: {
      type: "string",
      description: "Optional IP address for localized results.",
    },
    need_content: {
      type: "boolean",
      description: "Include page content in each result (default false).",
    },
  },
  required: ["query"],
  additionalProperties: false,
} as const;

type SearchArgs = {
  query?: unknown;
  max_results?: unknown;
  ori_question?: unknown;
  localization?: unknown;
  need_content?: unknown;
};

export async function executeDeepSeekWebSearch(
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
    throw new Error("DeepSeek Search requires a configured DeepSeek provider instance.");
  }
  const query = typeof args.query === "string" ? args.query.trim() : "";
  if (!query) {
    throw new Error("query must be a non-empty string.");
  }

  const instances = await input.providerInstances.listInstances("deepseek");
  let resolved: { baseUrl: string; apiKey: string } | undefined;
  for (const instance of instances) {
    const key = (
      await input.providerInstances.getCredential(instance.instanceId, "apiKey")
    )?.trim();
    if (key) {
      resolved = {
        baseUrl: resolveDeepSeekOpenAiBaseUrl(instance.config),
        apiKey: key,
      };
      break;
    }
  }
  if (!resolved) {
    throw new Error("No DeepSeek instance with an API key is configured.");
  }

  const requestBody: Record<string, unknown> = {
    query,
  };
  if (typeof args.max_results === "number" && Number.isFinite(args.max_results)) {
    requestBody.count = Math.floor(args.max_results);
  }
  if (typeof args.ori_question === "string" && args.ori_question.trim().length > 0) {
    requestBody.ori_question = args.ori_question.trim();
  }
  if (typeof args.localization === "string" && args.localization.trim().length > 0) {
    requestBody.localization = args.localization.trim();
  }
  if (typeof args.need_content === "boolean") {
    requestBody.need_content = args.need_content;
  }

  const response = await fetchImpl(`${resolved.baseUrl}/tools/search`, {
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
      `DeepSeek search failed (HTTP ${response.status}): ${responseText.trim() || response.statusText}`,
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

export function createDeepSeekSearchMcpServer(input: {
  providerInstances?: ProviderInstancesAccessor;
  fetch?: typeof globalThis.fetch;
}): McpServer {
  const server = new McpServer({
    name: DEEPSEEK_SEARCH_MCP_SERVER_NAME,
    version: "1.0.0",
  });

  server.registerTool(
    "web_search",
    {
      description:
        "Search the web for up-to-date information using DeepSeek Search. Returns page titles, URLs, snippets, and content.",
      inputSchema: fromJsonSchema<SearchArgs>(WEB_SEARCH_INPUT_SCHEMA as never),
      annotations: {
        readOnlyHint: true,
        openWorldHint: true,
      },
    },
    async (args: SearchArgs) => executeDeepSeekWebSearch(args, input),
  );

  return server;
}
