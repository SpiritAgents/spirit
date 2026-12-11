import {
  HOOK_EVENT_NAMES,
  HOOK_SCOPES,
  MCP_SCOPES,
  MCP_TRANSPORT_TYPES,
  decodeMcpCapabilities,
  optionalBoolean,
  optionalFiniteNumber,
  optionalJsonObjectField,
  optionalString,
  requireEnum,
  requireFiniteNumber,
  requireObject,
  requireString,
} from "../payload-decoders.js";
import type { StaticApiRoute } from "./router.js";

export const mcpRoutes: readonly StaticApiRoute[] = [
  {
    method: "POST",
    path: "/api/mcps",
    handler: ({ body, runHostCommand }) => {
      const obj = requireObject(body);
      const name = requireString(obj, "name", { nonEmpty: true });
      const scope = requireEnum(obj, "scope", MCP_SCOPES);
      const transportType = requireEnum(obj, "transportType", MCP_TRANSPORT_TYPES);
      const endpoint = requireString(obj, "endpoint", { nonEmpty: true });
      const metadata = optionalString(obj, "metadata");
      const capabilities =
        obj.capabilities !== undefined
          ? decodeMcpCapabilities(obj.capabilities, "capabilities")
          : undefined;
      return runHostCommand("addMcpServer", {
        request: {
          name,
          scope,
          transportType,
          endpoint,
          ...(metadata !== undefined ? { metadata } : {}),
          ...(capabilities !== undefined ? { capabilities } : {}),
        },
      });
    },
  },
  {
    method: "POST",
    path: "/api/mcps/remove",
    handler: ({ body, runHostCommand }) => {
      const obj = requireObject(body);
      const name = requireString(obj, "name", { nonEmpty: true });
      const scope = requireEnum(obj, "scope", MCP_SCOPES);
      return runHostCommand("deleteMcpServer", {
        request: { name, scope },
      });
    },
  },
  {
    method: "POST",
    path: "/api/mcps/inspect",
    handler: ({ body, runHostCommand }) => {
      const obj = requireObject(body);
      const name = requireString(obj, "name", { nonEmpty: true });
      return runHostCommand("inspectMcpServer", { name });
    },
  },
  {
    method: "POST",
    path: "/api/hooks",
    handler: ({ body, runHostCommand }) => {
      const obj = requireObject(body);
      const scope = requireEnum(obj, "scope", HOOK_SCOPES);
      const event = requireEnum(obj, "event", HOOK_EVENT_NAMES);
      const command = requireString(obj, "command", { nonEmpty: true });
      const timeout = optionalFiniteNumber(obj, "timeout");
      const failClosed = optionalBoolean(obj, "failClosed");
      const matcher = optionalString(obj, "matcher");
      return runHostCommand("saveHookEntry", {
        request: {
          scope,
          event,
          command,
          ...(timeout !== undefined ? { timeout } : {}),
          ...(failClosed !== undefined ? { failClosed } : {}),
          ...(matcher !== undefined ? { matcher } : {}),
        },
      });
    },
  },
  {
    method: "POST",
    path: "/api/hooks/remove",
    handler: ({ body, runHostCommand }) => {
      const obj = requireObject(body);
      const scope = requireEnum(obj, "scope", HOOK_SCOPES);
      const event = requireEnum(obj, "event", HOOK_EVENT_NAMES);
      const index = requireFiniteNumber(obj, "index");
      return runHostCommand("deleteHookEntry", {
        request: { scope, event, index },
      });
    },
  },
  {
    method: "POST",
    path: "/api/mcp-apps/read-resource",
    handler: ({ body, runHostCommand }) => {
      const obj = requireObject(body);
      const server = requireString(obj, "server", { nonEmpty: true });
      const uri = requireString(obj, "uri", { nonEmpty: true });
      const sessionId = optionalString(obj, "sessionId");
      return runHostCommand("mcpAppReadResource", {
        request: {
          server,
          uri,
          ...(sessionId !== undefined ? { sessionId } : {}),
        },
      });
    },
  },
  {
    method: "POST",
    path: "/api/mcp-apps/call-tool",
    handler: ({ body, runHostCommand }) => {
      const obj = requireObject(body);
      const server = requireString(obj, "server", { nonEmpty: true });
      const tool = requireString(obj, "tool", { nonEmpty: true });
      const args = optionalJsonObjectField(obj, "arguments");
      const sessionId = optionalString(obj, "sessionId");
      const approved = optionalBoolean(obj, "approved");
      return runHostCommand("mcpAppCallTool", {
        request: {
          server,
          tool,
          ...(args !== undefined ? { arguments: args } : {}),
          ...(sessionId !== undefined ? { sessionId } : {}),
          ...(approved !== undefined ? { approved } : {}),
        },
      });
    },
  },
  {
    method: "POST",
    path: "/api/mcp-apps/update-model-context",
    handler: ({ body, runHostCommand }) => {
      const obj = requireObject(body);
      const appId = requireString(obj, "appId", { nonEmpty: true });
      const server = requireString(obj, "server", { nonEmpty: true });
      const toolName = optionalString(obj, "toolName");
      const text = optionalString(obj, "text");
      const structuredContent = optionalJsonObjectField(obj, "structuredContent");
      const sessionId = optionalString(obj, "sessionId");
      return runHostCommand("mcpAppUpdateModelContext", {
        request: {
          appId,
          server,
          ...(toolName !== undefined ? { toolName } : {}),
          ...(text !== undefined ? { text } : {}),
          ...(structuredContent !== undefined ? { structuredContent } : {}),
          ...(sessionId !== undefined ? { sessionId } : {}),
        },
      });
    },
  },
];
