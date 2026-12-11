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

import { resolveMoonshotBaseUrl } from "./endpoints.js";

export const MOONSHOT_SEARCH_MCP_SERVER_NAME = "moonshot-search";
const MOONSHOT_PROVIDER_ID = "moonshot-ai";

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
};

type SearchArgs = {
  query?: unknown;
  max_results?: unknown;
  sites?: unknown;
  time_window?: unknown;
};

const MOONSHOT_WEB_SEARCH_CONFIG: ProviderWebSearchConfig = {
  providerId: MOONSHOT_PROVIDER_ID,
  providerLabel: "Moonshot AI",
  resolveBaseUrl: resolveMoonshotBaseUrl,
  endpointPath: "/tools/search_pro",
  buildRequestBody: (query, args) => {
    const requestBody: Record<string, unknown> = {
      text_query: query,
    };
    const maxResults = readFiniteNumber(args.max_results);
    if (maxResults !== undefined) {
      requestBody.limit = Math.floor(maxResults);
    }
    if (Array.isArray(args.sites) && args.sites.length > 0) {
      requestBody.sites = args.sites.filter((item): item is string => typeof item === "string");
    }
    const timeWindow = asRecord(args.time_window);
    if (timeWindow !== undefined) {
      requestBody.time_window = timeWindow;
    }
    return requestBody;
  },
};

export function executeMoonshotWebSearch(
  args: SearchArgs,
  input: ExecuteProviderWebSearchInput,
): Promise<ProviderWebSearchToolResult> {
  return executeProviderWebSearch(MOONSHOT_WEB_SEARCH_CONFIG, args, input);
}

export function createMoonshotSearchMcpServer(input: ExecuteProviderWebSearchInput): McpServer {
  return createProviderWebSearchMcpServer({
    ...MOONSHOT_WEB_SEARCH_CONFIG,
    ...input,
    serverName: MOONSHOT_SEARCH_MCP_SERVER_NAME,
    description:
      "Search the web for up-to-date information using Moonshot Search. Returns page titles, URLs, snippets, and content.",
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
