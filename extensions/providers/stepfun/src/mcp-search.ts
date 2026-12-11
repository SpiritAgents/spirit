import { fromJsonSchema, McpServer, type JsonSchemaType } from "@modelcontextprotocol/server";
import type { JsonObject } from "@spiritagent/provider";
import { readFiniteNumber } from "@spiritagent/provider/helpers";
import {
  createProviderWebSearchMcpServer,
  executeProviderWebSearch,
  type ExecuteProviderWebSearchInput,
  type ProviderWebSearchConfig,
  type ProviderWebSearchToolResult,
} from "@spiritagent/provider/mcp";

import { resolveStepFunBaseUrl } from "./endpoints.js";

export const STEPFUN_SEARCH_MCP_SERVER_NAME = "stepfun-search";
const STEPFUN_PROVIDER_ID = "stepfun";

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

const STEPFUN_WEB_SEARCH_CONFIG: ProviderWebSearchConfig = {
  providerId: STEPFUN_PROVIDER_ID,
  providerLabel: "StepFun",
  resolveBaseUrl: resolveStepFunBaseUrl,
  endpointPath: "/search",
  buildRequestBody: (query, args) => {
    const requestBody: Record<string, unknown> = {
      query,
    };
    const maxResults = readFiniteNumber(args.max_results);
    if (maxResults !== undefined) {
      requestBody.n = Math.floor(maxResults);
    }
    return requestBody;
  },
};

export function executeStepFunWebSearch(
  args: SearchArgs,
  input: ExecuteProviderWebSearchInput,
): Promise<ProviderWebSearchToolResult> {
  return executeProviderWebSearch(STEPFUN_WEB_SEARCH_CONFIG, args, input);
}

export function createStepFunSearchMcpServer(input: ExecuteProviderWebSearchInput): McpServer {
  return createProviderWebSearchMcpServer({
    ...STEPFUN_WEB_SEARCH_CONFIG,
    ...input,
    serverName: STEPFUN_SEARCH_MCP_SERVER_NAME,
    description:
      "Search the web for up-to-date information using StepFun Search. Returns page titles, URLs, snippets, and content.",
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
