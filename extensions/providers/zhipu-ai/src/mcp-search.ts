import { fromJsonSchema, McpServer, type JsonSchemaType } from "@modelcontextprotocol/server";
import type { JsonObject } from "@spiritagent/provider";
import { asRecord, readFiniteNumber } from "@spiritagent/provider/helpers";
import {
  createProviderWebSearchMcpServer,
  executeProviderWebSearch,
  type ExecuteProviderWebSearchInput,
  type ProviderWebSearchConfig,
  type ProviderWebSearchToolResult,
} from "@spiritagent/provider/mcp";

import { resolveZhipuAiBaseUrl } from "./endpoints.js";

export const ZHIPU_AI_SEARCH_MCP_SERVER_NAME = "zhipu-ai-search";
const ZHIPU_AI_PROVIDER_ID = "zhipu-ai";

const WEB_SEARCH_INPUT_SCHEMA: JsonObject & JsonSchemaType = {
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
};

type SearchArgs = {
  query?: unknown;
  max_results?: unknown;
};

function normalizeSearchResponse(parsed: unknown): Record<string, unknown> {
  const rec = asRecord(parsed);
  if (!rec) {
    return { results: parsed };
  }
  const rawResults = rec.search_result;
  if (!Array.isArray(rawResults)) {
    return rec;
  }
  const results = rawResults
    .map((item) => asRecord(item))
    .filter((item): item is Record<string, unknown> => item !== undefined)
    .map((item) => ({
      ...(typeof item.title === "string" ? { title: item.title } : {}),
      ...(typeof item.link === "string" ? { url: item.link } : {}),
      ...(typeof item.media === "string" ? { site: item.media } : {}),
      ...(typeof item.publish_date === "string" ? { time: item.publish_date } : {}),
      ...(typeof item.content === "string" ? { content: item.content } : {}),
    }));
  return { results };
}

const ZHIPU_AI_WEB_SEARCH_CONFIG: ProviderWebSearchConfig = {
  providerId: ZHIPU_AI_PROVIDER_ID,
  providerLabel: "Zhipu AI",
  resolveBaseUrl: resolveZhipuAiBaseUrl,
  endpointPath: "/web_search",
  buildRequestBody: (query, args) => {
    const requestBody: Record<string, unknown> = {
      search_engine: "search_std",
      search_intent: false,
      search_query: query,
    };
    const maxResults = readFiniteNumber(args.max_results);
    if (maxResults !== undefined) {
      requestBody.count = Math.floor(maxResults);
    }
    return requestBody;
  },
  normalizeResponse: normalizeSearchResponse,
};

export function executeZhipuAiWebSearch(
  args: SearchArgs,
  input: ExecuteProviderWebSearchInput,
): Promise<ProviderWebSearchToolResult> {
  return executeProviderWebSearch(ZHIPU_AI_WEB_SEARCH_CONFIG, args, input);
}

export function createZhipuAiSearchMcpServer(input: ExecuteProviderWebSearchInput): McpServer {
  return createProviderWebSearchMcpServer({
    ...ZHIPU_AI_WEB_SEARCH_CONFIG,
    ...input,
    serverName: ZHIPU_AI_SEARCH_MCP_SERVER_NAME,
    description:
      "Search the web for up-to-date information using Zhipu AI Search. Returns page titles, URLs, and content.",
    inputSchema: WEB_SEARCH_INPUT_SCHEMA,
    createServer: (registration) => {
      const server = new McpServer(registration.serverInfo, registration.serverOptions);
      server.registerTool(
        registration.toolName,
        {
          description: registration.toolConfig.description,
          inputSchema: fromJsonSchema<Record<string, unknown>>(WEB_SEARCH_INPUT_SCHEMA),
          annotations: registration.toolConfig.annotations,
          _meta: registration.toolConfig["_meta"],
        },
        async (args, ctx) => {
          const result = await registration.handler(args, {
            mcpReq: { _meta: ctx.mcpReq["_meta"] },
          });
          return {
            content: result.content,
            structuredContent: result.structuredContent,
          };
        },
      );
      return server;
    },
  });
}
