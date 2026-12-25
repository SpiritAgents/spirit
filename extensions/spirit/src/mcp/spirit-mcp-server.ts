import path from "node:path";

import { fromJsonSchema, McpServer } from "@modelcontextprotocol/server";
import {
  readSpiritSessionContext,
  SPIRIT_ACCESS_KEY,
  SPIRIT_ACCESS_RESOLVE_METHOD,
  type SpiritExtensionMcpServerContext,
  type SpiritMcpAccessDeclaration,
  type SpiritMcpAccessResolveResult,
  type SpiritSessionInfo,
  type SpiritWorkspaceEntry,
  type SpiritWorkspaceTarget,
} from "@spiritagent/extension-sdk";

import { registerModelsTool } from "./models.js";
import { registerThreadTools, resolveThreadAccess } from "./thread-tools.js";
import { formatMoveWorkspaceApproval } from "../locales.js";

export const SPIRIT_MCP_SERVER_NAME = "spirit";
export const MOVE_WORKSPACE_TOOL_NAME = "move_workspace";
export const NO_WORKSPACE_TARGET = "none";

type JsonSchema = Record<string, unknown>;
type Args = Record<string, unknown>;

const MOVE_WORKSPACE_ACCESS: SpiritMcpAccessDeclaration = { perCall: true };

export function normalizeWorkspacePathKey(
  workspaceRoot: string,
  platform: NodeJS.Platform = process.platform,
): string {
  const isWindowsPath =
    platform === "win32" ||
    /^[a-zA-Z]:[\\/]/.test(workspaceRoot) ||
    workspaceRoot.startsWith("\\\\");
  let normalized = (
    isWindowsPath ? path.win32.resolve(workspaceRoot) : path.posix.resolve(workspaceRoot)
  ).replace(/\\/g, "/");
  if (/^\/+$/.test(normalized)) {
    normalized = "/";
  } else if (/^[a-zA-Z]:\/+$/.test(normalized)) {
    normalized = `${normalized.slice(0, 2)}/`;
  } else {
    normalized = normalized.replace(/\/+$/g, "");
  }
  return platform === "win32" || platform === "darwin" ? normalized.toLowerCase() : normalized;
}

function extractWorkspacePaths(entries: readonly SpiritWorkspaceEntry[]): string[] {
  const seen = new Set<string>();
  const paths: string[] = [];
  for (const entry of entries) {
    const trimmed = entry.path.trim();
    if (!trimmed || trimmed === NO_WORKSPACE_TARGET) {
      continue;
    }
    const key = normalizeWorkspacePathKey(trimmed);
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    paths.push(trimmed);
  }
  return paths;
}

function sameStringList(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

export function buildMoveWorkspaceInputSchema(workspacePaths: readonly string[]): JsonSchema {
  return {
    type: "object",
    properties: {
      workspace: {
        type: "string",
        enum: [...workspacePaths, NO_WORKSPACE_TARGET],
        description:
          'Target existing workspace directory path, or "none" to unbind the session from any workspace.',
      },
    },
    required: ["workspace"],
    additionalProperties: false,
  };
}

function isAlreadyInTargetWorkspace(
  session: SpiritSessionInfo,
  target: SpiritWorkspaceTarget,
): boolean {
  if (session.workLocation === "worktree") {
    return false;
  }
  if (target.kind === "none") {
    return session.workspaceBinding === "none";
  }
  return (
    session.workspaceBinding === "workspace" &&
    normalizeWorkspacePathKey(session.workspaceRoot) ===
      normalizeWorkspacePathKey(target.workspaceRoot)
  );
}

/**
 * The Spirit App MCP server (`tools.spirit.*` in Code Mode).
 *
 * Exposes `move_workspace` whose allowed target `enum` mirrors the Daemon's live workspace
 * catalog plus `"none"`, refreshed via `notifications/tools/list_changed` whenever workspaces
 * change, and gated by per-call localized `spirit/access` approval.
 */
export function createSpiritMcpServer(context: SpiritExtensionMcpServerContext): McpServer {
  const { host, product } = context;
  const server = new McpServer(
    { name: SPIRIT_MCP_SERVER_NAME, title: product.name, version: "1.0.0" },
    { capabilities: { tools: { listChanged: true } } },
  );

  registerModelsTool(server, context);
  registerThreadTools(server, context);

  let currentPaths: string[] = [];
  let currentPathSet = new Set<string>();
  let workspacesSynced = false;
  let inFlightWorkspaceSync: Promise<void> | undefined;
  let workspaceChangeVersion = 0;
  let unsubscribeWorkspaces: (() => void) | undefined;
  let closed = false;

  const moveWorkspaceTool = server.registerTool(
    MOVE_WORKSPACE_TOOL_NAME,
    {
      description:
        'Move the current session to another existing workspace or to "none" (no workspace). Subsequent tool calls run in the new workspace; prior relative paths no longer apply.',
      inputSchema: fromJsonSchema<Args>(buildMoveWorkspaceInputSchema(currentPaths) as never),
      annotations: {
        openWorldHint: false,
        idempotentHint: true,
      },
      _meta: {
        [SPIRIT_ACCESS_KEY]: MOVE_WORKSPACE_ACCESS,
      },
    },
    async (args: Args, ctx) => {
      const sessionContext = readSpiritSessionContext(ctx.mcpReq["_meta"]);
      if (!sessionContext) {
        throw new Error("Missing caller session context for move_workspace.");
      }
      const target = await resolveTargetWorkspace(args.workspace);
      let moved: Awaited<ReturnType<typeof host.sessions.moveWorkspace>>;
      try {
        moved = await host.sessions.moveWorkspace(sessionContext.sessionId, target);
      } catch (error) {
        if (target.kind === "workspace") {
          await syncWorkspacesFromList().catch(() => undefined);
        }
        throw error;
      }
      const payload = {
        unchanged: moved.unchanged,
        previousWorkspace:
          moved.previousWorkspaceBinding === "none"
            ? NO_WORKSPACE_TARGET
            : moved.previousWorkspaceRoot,
        workspace:
          moved.session.workspaceBinding === "none"
            ? NO_WORKSPACE_TARGET
            : moved.session.workspaceRoot,
        workspaceBinding: moved.session.workspaceBinding,
        workLocation: moved.session.workLocation,
        ...(moved.untrustedCapabilitiesSkipped ? { untrustedCapabilitiesSkipped: true } : {}),
      };
      return {
        content: [{ type: "text" as const, text: JSON.stringify(payload) }],
        structuredContent: payload,
      };
    },
  );

  const applyWorkspaces = (entries: readonly SpiritWorkspaceEntry[]): void => {
    const nextPaths = extractWorkspacePaths(entries);
    if (sameStringList(currentPaths, nextPaths)) {
      return;
    }
    currentPaths = nextPaths;
    currentPathSet = new Set(nextPaths);
    moveWorkspaceTool.update({
      paramsSchema: fromJsonSchema<Args>(buildMoveWorkspaceInputSchema(currentPaths) as never),
    });
  };

  const syncWorkspacesFromList = async (): Promise<void> => {
    if (inFlightWorkspaceSync) {
      return inFlightWorkspaceSync;
    }
    const sync = (async () => {
      const versionBeforeList = workspaceChangeVersion;
      const existing = await host.workspaces.list();
      if (!closed && !context.signal.aborted && workspaceChangeVersion === versionBeforeList) {
        applyWorkspaces(existing);
        workspacesSynced = true;
      }
    })();
    inFlightWorkspaceSync = sync;
    try {
      await sync;
    } finally {
      if (inFlightWorkspaceSync === sync) {
        inFlightWorkspaceSync = undefined;
      }
    }
  };

  const resolveTargetWorkspace = async (rawWorkspace: unknown): Promise<SpiritWorkspaceTarget> => {
    if (typeof rawWorkspace !== "string" || !rawWorkspace) {
      throw new Error("workspace must be a non-empty string.");
    }
    if (rawWorkspace === NO_WORKSPACE_TARGET) {
      return { kind: "none" };
    }
    if (!path.isAbsolute(rawWorkspace)) {
      throw new Error(`Unknown workspace: ${rawWorkspace}`);
    }
    // Check the live cache (seeded on connect and kept fresh via onChange) before falling back
    // to host.workspaces.list() on a miss.
    if (!workspacesSynced || !currentPathSet.has(rawWorkspace)) {
      const joinedInFlight = inFlightWorkspaceSync !== undefined;
      await syncWorkspacesFromList();
      // If we joined a list() that started before a silent addition, issue one fresh check.
      if (joinedInFlight && !currentPathSet.has(rawWorkspace)) {
        await syncWorkspacesFromList();
      }
    }
    if (!currentPathSet.has(rawWorkspace)) {
      throw new Error(`Unknown workspace: ${rawWorkspace}`);
    }
    return { kind: "workspace", workspaceRoot: rawWorkspace };
  };

  server.server.fallbackRequestHandler = async (
    request,
    ctx,
  ): Promise<SpiritMcpAccessResolveResult> => {
    if (request.method !== SPIRIT_ACCESS_RESOLVE_METHOD) {
      throw new Error(`Unsupported request: ${request.method}`);
    }
    const params = (request.params ?? {}) as {
      name?: unknown;
      arguments?: unknown;
      locale?: unknown;
      _meta?: Record<string, unknown>;
    };
    const threadAccess = await resolveThreadAccess(
      context,
      params.name,
      params.arguments,
      params["_meta"] ?? ctx.mcpReq["_meta"],
      typeof params.locale === "string" ? params.locale : context.locale,
    );
    if (threadAccess) return threadAccess;
    if (params.name !== MOVE_WORKSPACE_TOOL_NAME) {
      throw new Error(`Tool ${String(params.name)} does not support spirit/access resolution.`);
    }
    const rawArgs = params.arguments ?? {};
    if (typeof rawArgs !== "object" || rawArgs === null || Array.isArray(rawArgs)) {
      throw new Error("Invalid arguments for move_workspace.");
    }
    const args = rawArgs as Args;
    const unknownKey = Object.keys(args).find((key) => key !== "workspace");
    if (unknownKey !== undefined) {
      throw new Error(`Unexpected argument for move_workspace: ${unknownKey}`);
    }
    const target = await resolveTargetWorkspace(args.workspace);
    const sessionContext = readSpiritSessionContext(params["_meta"] ?? ctx.mcpReq["_meta"]);
    if (!sessionContext) {
      throw new Error("Missing caller session context for move_workspace.");
    }
    const session = await host.sessions.get(sessionContext.sessionId);
    if (!session) {
      throw new Error(`Unknown session: ${sessionContext.sessionId}`);
    }
    if (isAlreadyInTargetWorkspace(session, target)) {
      return { skip: true };
    }
    const locale = typeof params.locale === "string" ? params.locale : context.locale;
    return {
      title: formatMoveWorkspaceApproval(locale, product.name, target),
    };
  };

  function onExtensionAbort(): void {
    cleanupWorkspacesSubscription();
  }

  function cleanupWorkspacesSubscription(): void {
    if (unsubscribeWorkspaces) {
      unsubscribeWorkspaces();
      unsubscribeWorkspaces = undefined;
    }
    context.signal.removeEventListener("abort", onExtensionAbort);
  }

  const connect = server.connect.bind(server);
  const close = server.close.bind(server);

  server.connect = async (transport) => {
    if (closed || context.signal.aborted) {
      throw new Error("Spirit MCP server cannot connect after being closed or aborted.");
    }
    if (!unsubscribeWorkspaces) {
      unsubscribeWorkspaces = host.workspaces.onChange((entries) => {
        if (closed || context.signal.aborted) {
          return;
        }
        workspaceChangeVersion += 1;
        applyWorkspaces(entries);
        workspacesSynced = true;
      });
      context.signal.addEventListener("abort", onExtensionAbort, { once: true });
    }
    try {
      const versionBeforeList = workspaceChangeVersion;
      const initial = await host.workspaces.list();
      if (closed || context.signal.aborted) {
        cleanupWorkspacesSubscription();
        throw new Error("Spirit MCP server was closed or aborted while connecting.");
      }
      if (workspaceChangeVersion === versionBeforeList) {
        applyWorkspaces(initial);
        workspacesSynced = true;
      }
      await connect(transport);
      if (closed || context.signal.aborted) {
        cleanupWorkspacesSubscription();
        await close().catch(() => undefined);
        throw new Error("Spirit MCP server was closed or aborted while connecting.");
      }
    } catch (error) {
      cleanupWorkspacesSubscription();
      throw error;
    }
  };

  server.close = async () => {
    closed = true;
    cleanupWorkspacesSubscription();
    await close();
  };

  return server;
}
