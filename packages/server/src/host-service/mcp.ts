import { parseMcpConfigFile, parseMcpServerConfig } from "@spiritagent/agent-core";
import {
  addMcpServer,
  deleteMcpServer,
  initializeMcpConfig,
  readMcpConfigFiles,
  setMcpServerEnabled,
} from "@spiritagent/mcp/config-files";
import {
  applyWorkspaceMcpTrustDecision,
  computeWorkspaceMcpContentHash,
  readWorkspaceMcpRawText,
  syncWorkspaceMcpTrustAfterHostEdit,
} from "@spiritagent/mcp/trust";

import {
  optionalBoolean,
  optionalEnum,
  optionalRecord,
  optionalString,
  requireEnum,
  requireNonEmptyString,
  requireWorkspaceRoot,
} from "./params.js";
import type { HostRpcHandlerMap } from "./types.js";

const MCP_SCOPES = ["workspace", "user"] as const;
const WORKSPACE_MCP_TRUST_DECISIONS = ["allowOnce", "deny", "alwaysTrust"] as const;

export const mcpHandlers: HostRpcHandlerMap = {
  "host.mcp": async (params, ctx) => {
    const workspaceRoot = requireWorkspaceRoot(params);
    const service = ctx.sessions.mcpRegistry.forWorkspace(workspaceRoot);
    const action = optionalString(params, "action") ?? "";
    const inner = optionalRecord(params, "params") ?? {};

    switch (action) {
      case "readMcpConfig":
        return readMcpConfigFiles({ spiritDataDir: ctx.spiritDataDir, workspaceRoot });
      case "listMcpServers":
        return service.listServers();
      case "inspectMcpServer":
        return service.inspectServer(optionalString(inner, "name") ?? "");
      case "listMcpTools":
        return service.listTools(optionalString(inner, "name") ?? "");
      case "listMcpResources":
        return service.listResources(optionalString(inner, "name") ?? "");
      case "listMcpPrompts":
        return service.listPrompts(optionalString(inner, "name") ?? "");
      case "listCachedMcpPrompts":
        return service.listCachedPrompts(optionalString(inner, "name") ?? "");
      case "getMcpPrompt":
        return service.getPrompt(
          optionalString(inner, "server") ?? "",
          optionalString(inner, "prompt") ?? "",
          optionalString(inner, "argsJson"),
        );
      case "callMcpTool":
        return service.callTool(
          optionalString(inner, "server") ?? "",
          optionalString(inner, "tool") ?? "",
          optionalString(inner, "argsJson"),
        );
      case "readMcpResource":
        return service.readResource(
          optionalString(inner, "server") ?? "",
          optionalString(inner, "uri") ?? "",
        );
      case "mcpStatusSnapshot":
        return service.statusSnapshot();
      case "startMcpBackgroundRefresh":
        service.startBackgroundRefreshInBackground(true);
        return service.statusSnapshot();
      case "initializeMcpConfig": {
        const scope = optionalEnum(inner, "scope", MCP_SCOPES) ?? "user";
        const beforeRawText =
          scope === "workspace" ? readWorkspaceMcpRawText(workspaceRoot) : undefined;
        const parsedConfig =
          inner["config"] !== undefined ? parseMcpConfigFile(inner["config"]) : undefined;
        const result = await initializeMcpConfig({
          scope,
          spiritDataDir: ctx.spiritDataDir,
          workspaceRoot,
          force: optionalBoolean(inner, "force") === true,
          ...(parsedConfig !== undefined ? { config: parsedConfig } : {}),
        });
        if (scope === "workspace") {
          await syncWorkspaceMcpTrustAfterHostEdit({
            spiritDataDir: ctx.spiritDataDir,
            workspaceRoot,
            beforeRawText,
            afterRawText: readWorkspaceMcpRawText(workspaceRoot),
            grantWhenUntrusted: beforeRawText === undefined,
          });
        }
        await ctx.sessions.mcpRegistry.refreshAllConfigs();
        return { path: result };
      }
      case "addMcpServer": {
        const scope = optionalEnum(inner, "scope", MCP_SCOPES) ?? "user";
        const name = optionalString(inner, "name") ?? "";
        const parsedConfig = parseMcpServerConfig(name.trim() || "(unnamed)", inner["config"]);
        const beforeRawText =
          scope === "workspace" ? readWorkspaceMcpRawText(workspaceRoot) : undefined;
        const result = await addMcpServer({
          scope,
          spiritDataDir: ctx.spiritDataDir,
          workspaceRoot,
          name,
          config: parsedConfig,
        });
        if (scope === "workspace") {
          await syncWorkspaceMcpTrustAfterHostEdit({
            spiritDataDir: ctx.spiritDataDir,
            workspaceRoot,
            beforeRawText,
            afterRawText: readWorkspaceMcpRawText(workspaceRoot),
            grantWhenUntrusted: beforeRawText === undefined,
          });
        }
        await ctx.sessions.mcpRegistry.refreshAllConfigs();
        return { path: result };
      }
      case "deleteMcpServer": {
        const scope = optionalEnum(inner, "scope", MCP_SCOPES) ?? "user";
        const beforeRawText =
          scope === "workspace" ? readWorkspaceMcpRawText(workspaceRoot) : undefined;
        await deleteMcpServer({
          scope,
          spiritDataDir: ctx.spiritDataDir,
          workspaceRoot,
          name: optionalString(inner, "name") ?? "",
        });
        if (scope === "workspace") {
          await syncWorkspaceMcpTrustAfterHostEdit({
            spiritDataDir: ctx.spiritDataDir,
            workspaceRoot,
            beforeRawText,
            afterRawText: readWorkspaceMcpRawText(workspaceRoot),
          });
        }
        await ctx.sessions.mcpRegistry.refreshAllConfigs();
        return null;
      }
      case "setMcpServerEnabled": {
        const scope = optionalEnum(inner, "scope", MCP_SCOPES);
        const beforeRawText = readWorkspaceMcpRawText(workspaceRoot);
        const result = await setMcpServerEnabled({
          ...(scope ? { scope } : {}),
          spiritDataDir: ctx.spiritDataDir,
          workspaceRoot,
          name: optionalString(inner, "name") ?? "",
          enabled: optionalBoolean(inner, "enabled") === true,
        });
        await syncWorkspaceMcpTrustAfterHostEdit({
          spiritDataDir: ctx.spiritDataDir,
          workspaceRoot,
          beforeRawText,
          afterRawText: readWorkspaceMcpRawText(workspaceRoot),
        });
        await ctx.sessions.mcpRegistry.refreshAllConfigs();
        return { path: result };
      }
      case "applyWorkspaceMcpTrust": {
        const contentHash = requireNonEmptyString(inner, "contentHash");
        const decision = requireEnum(
          inner,
          "decision",
          WORKSPACE_MCP_TRUST_DECISIONS,
          "invalid workspace capability trust decision",
        );
        const rawText = readWorkspaceMcpRawText(workspaceRoot);
        if (rawText === undefined || computeWorkspaceMcpContentHash(rawText) !== contentHash) {
          return { applied: false };
        }
        await applyWorkspaceMcpTrustDecision({
          spiritDataDir: ctx.spiritDataDir,
          workspaceRoot,
          contentHash,
          decision,
        });
        if (decision !== "deny") {
          await ctx.sessions.mcpRegistry.refreshAllConfigs();
        }
        return { applied: true };
      }
      default:
        throw new Error(`unknown mcp action: ${action}`);
    }
  },
};
