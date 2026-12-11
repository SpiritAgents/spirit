import { fromJsonSchema, McpServer, type JsonSchemaType } from "@modelcontextprotocol/server";
import type { JsonObject } from "@spiritagent/provider";
import { asRecord } from "@spiritagent/provider/helpers";
import {
  createProviderWebSearchMcpServer,
  executeProviderWebSearch,
  type ExecuteProviderWebSearchInput,
  type ProviderWebSearchConfig,
  type ProviderWebSearchToolResult,
} from "@spiritagent/provider/mcp";

import { resolveKimiCodeBaseUrl } from "./endpoints.js";

export const KIMI_CODE_SEARCH_MCP_SERVER_NAME = "kimi-code-search";
const KIMI_CODE_PROVIDER_ID = "kimi-code";

const WEB_SEARCH_INPUT_SCHEMA: JsonObject & JsonSchemaType = {
  type: "object",
  properties: {
    query: {
      type: "string",
      description: "Search query.",
    },
  },
  required: ["query"],
  additionalProperties: false,
};

type SearchArgs = {
  query?: unknown;
};

function normalizeSearchResponse(parsed: unknown): Record<string, unknown> {
  const rec = asRecord(parsed);
  if (!rec) {
    return { results: parsed };
  }
  const rawResults = rec.search_results;
  if (!Array.isArray(rawResults)) {
    return rec;
  }
  const results = rawResults
    .map((item) => asRecord(item))
    .filter((item): item is Record<string, unknown> => item !== undefined)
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

const KIMI_CODE_WEB_SEARCH_CONFIG: ProviderWebSearchConfig = {
  providerId: KIMI_CODE_PROVIDER_ID,
  providerLabel: "Kimi Code",
  resolveBaseUrl: resolveKimiCodeBaseUrl,
  endpointPath: "/search",
  buildRequestBody: (query) => ({ text_query: query }),
  normalizeResponse: normalizeSearchResponse,
};

export function executeKimiCodeWebSearch(
  args: SearchArgs,
  input: ExecuteProviderWebSearchInput,
): Promise<ProviderWebSearchToolResult> {
  return executeProviderWebSearch(KIMI_CODE_WEB_SEARCH_CONFIG, args, input);
}

export function createKimiCodeSearchMcpServer(input: ExecuteProviderWebSearchInput): McpServer {
  return createProviderWebSearchMcpServer({
    ...KIMI_CODE_WEB_SEARCH_CONFIG,
    ...input,
    serverName: KIMI_CODE_SEARCH_MCP_SERVER_NAME,
    description:
      "Search the web for up-to-date information using Kimi Code Search. Returns page titles, URLs, snippets, and content.",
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
