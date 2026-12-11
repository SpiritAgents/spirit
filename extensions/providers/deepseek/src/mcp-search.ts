import { fromJsonSchema, McpServer, type JsonSchemaType } from "@modelcontextprotocol/server";
import type { JsonObject } from "@spiritagent/provider";
import { readBoolean, readFiniteNumber, readNonEmptyString } from "@spiritagent/provider/helpers";
import {
  createProviderWebSearchMcpServer,
  executeProviderWebSearch,
  type ExecuteProviderWebSearchInput,
  type ProviderWebSearchConfig,
  type ProviderWebSearchToolResult,
} from "@spiritagent/provider/mcp";

import { resolveDeepSeekBaseUrl } from "./endpoints.js";

export const DEEPSEEK_SEARCH_MCP_SERVER_NAME = "deepseek-search";
const DEEPSEEK_PROVIDER_ID = "deepseek";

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
};

type SearchArgs = {
  query?: unknown;
  max_results?: unknown;
  ori_question?: unknown;
  localization?: unknown;
  need_content?: unknown;
};

const DEEPSEEK_WEB_SEARCH_CONFIG: ProviderWebSearchConfig = {
  providerId: DEEPSEEK_PROVIDER_ID,
  providerLabel: "DeepSeek",
  resolveBaseUrl: resolveDeepSeekBaseUrl,
  endpointPath: "/tools/search",
  buildRequestBody: (query, args) => {
    const requestBody: Record<string, unknown> = {
      query,
    };
    const maxResults = readFiniteNumber(args.max_results);
    if (maxResults !== undefined) {
      requestBody.count = Math.floor(maxResults);
    }
    const oriQuestion = readNonEmptyString(args.ori_question);
    if (oriQuestion !== undefined) {
      requestBody.ori_question = oriQuestion;
    }
    const localization = readNonEmptyString(args.localization);
    if (localization !== undefined) {
      requestBody.localization = localization;
    }
    const needContent = readBoolean(args.need_content);
    if (needContent !== undefined) {
      requestBody.need_content = needContent;
    }
    return requestBody;
  },
};

export function executeDeepSeekWebSearch(
  args: SearchArgs,
  input: ExecuteProviderWebSearchInput,
): Promise<ProviderWebSearchToolResult> {
  return executeProviderWebSearch(DEEPSEEK_WEB_SEARCH_CONFIG, args, input);
}

export function createDeepSeekSearchMcpServer(input: ExecuteProviderWebSearchInput): McpServer {
  return createProviderWebSearchMcpServer({
    ...DEEPSEEK_WEB_SEARCH_CONFIG,
    ...input,
    serverName: DEEPSEEK_SEARCH_MCP_SERVER_NAME,
    description:
      "Search the web for up-to-date information using DeepSeek Search. Returns page titles, URLs, snippets, and content.",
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
