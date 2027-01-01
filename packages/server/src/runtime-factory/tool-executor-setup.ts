import {
  buildDreamHostToolDefinitions,
  buildTodoHostToolDefinitions,
  type ActiveMcpProviderContext,
  type JsonObject,
  type JsonValue,
  type McpService,
} from "@spiritagent/agent-core";
import type {
  HostToolExecutorProxy,
  LocalHostToolService,
} from "@spiritagent/agent-core/host-bridge";
import type { ApprovalLevel } from "@spiritagent/api/approval-level";
import type { HostToolRequest } from "@spiritagent/api/tools";
import type { HostDreamScope, HostDreamSourceSessionRef } from "@spiritagent/automations/dreams";
import { appendLspDiagnosticsAfterWriteIfNeeded, LspService } from "@spiritagent/lsp";
import type { ResolvedModelProfile } from "@spiritagent/provider";
import { openSessionStore } from "@spiritagent/sessions/store/session-store";
import { createSessionTodoStore } from "@spiritagent/sessions/store/todo-store";
import { createNoopMcpAdapter, NodeHostToolService } from "@spiritagent/tools";
import type { HostFileChangeObserver } from "@spiritagent/workspace/file-rewind";

function isPlainJsonObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Compiler-checked adapter from the strongly typed `NodeHostToolService` to `agent-core`'s
 * `LocalHostToolService` boundary. Preserves object identity on produced `HostToolRequest`
 * instances so WeakMap-backed request metadata stays intact while catching signature drift via tsc.
 */
function adaptNodeHostToolService(service: NodeHostToolService): LocalHostToolService {
  const registeredRequests = new WeakMap<object, HostToolRequest>();

  const registerRequest = (request: HostToolRequest): JsonValue => {
    if (!isPlainJsonObject(request)) {
      throw new Error("NodeHostToolService produced a non-object tool request.");
    }
    registeredRequests.set(request, request);
    return request;
  };

  const tryResolveRequest = (request: JsonValue): HostToolRequest | undefined => {
    if (!isPlainJsonObject(request)) {
      return undefined;
    }
    const known = registeredRequests.get(request);
    if (known) {
      return known;
    }
    if (request["name"] === "read_file" && typeof request["path"] === "string") {
      const readRequest: HostToolRequest = {
        name: "read_file",
        path: request["path"],
        ...(typeof request["offset"] === "number" ? { offset: request["offset"] } : {}),
        ...(typeof request["limit"] === "number" ? { limit: request["limit"] } : {}),
      };
      registeredRequests.set(request, readRequest);
      return readRequest;
    }
    return undefined;
  };

  const requireRequest = (request: JsonValue): HostToolRequest => {
    const resolved = tryResolveRequest(request);
    if (!resolved) {
      throw new Error("Unexpected tool request passed to NodeHostToolService.");
    }
    return resolved;
  };

  return {
    toolDefinitionEnvironment: () => service.toolDefinitionEnvironment(),
    operatingSystemInfo: () => service.operatingSystemInfo(),
    parseCommand: async (message) => registerRequest(await service.parseCommand(message)),
    requestFromFunctionCall: async (name, argumentsJson) =>
      registerRequest(await service.requestFromFunctionCall(name, argumentsJson)),
    authorize: (request) => service.authorize(requireRequest(request)),
    describeApproval: (request) => service.describeApproval(requireRequest(request)),
    rememberApproval: (target, scope) => service.rememberApproval(target, scope),
    execute: async (request) => {
      const result = await service.execute(requireRequest(request));
      if (typeof result === "string") {
        return result;
      }
      return {
        ...result,
        content: result.content.map((part) => {
          switch (part.type) {
            case "text":
              return { type: "text" as const, text: part.text };
            case "image":
              return { type: "image" as const, path: part.path };
            case "video":
              return { type: "video" as const, path: part.path };
          }
        }),
      };
    },
    attachRequestMetadata: (request, metadata) => {
      const hostRequest = tryResolveRequest(request);
      if (!hostRequest) {
        return request;
      }
      return registerRequest(service.attachRequestMetadata(hostRequest, metadata));
    },
    shouldExecuteInBackground: (request) => {
      const hostRequest = tryResolveRequest(request);
      return hostRequest ? service.shouldExecuteInBackground(hostRequest) : false;
    },
    backgroundStatusText: (request) => {
      const hostRequest = tryResolveRequest(request);
      return hostRequest ? service.backgroundStatusText(hostRequest) : undefined;
    },
    abortRunningShell: () => service.abortRunningShell(),
    setTodoScope: (scope) => service.setTodoScope(scope),
    authorizeReadFilePath: (filePath, allowGeneratedMedia) =>
      service.authorizeReadFilePath(filePath, allowGeneratedMedia),
  };
}

export interface SetupRuntimeToolExecutorInput {
  workspaceRoot: string;
  spiritDataDir: string;
  sessionId: string;
  threadId: string;
  isDreamCollector: boolean;
  approvalLevel: ApprovalLevel;
  restrictFilesystemToWorkspace?: boolean;
  dreamScope?: HostDreamScope;
  dreamSourceSession?: HostDreamSourceSessionRef;
  mcpService: McpService;
  toolExecutor: HostToolExecutorProxy;
  modelProfile?: ResolvedModelProfile;
  activeMcpProvider?: ActiveMcpProviderContext;
  webFetchEnabled: boolean;
  onFileChange?: (change: unknown) => void;
}

export interface WiredToolExecutor {
  readonly service: NodeHostToolService;
  readonly fileChangeObserver: HostFileChangeObserver | undefined;
  readonly setApprovalLevel: (level: ApprovalLevel) => void;
  readonly getApprovalLevel: () => ApprovalLevel;
}

export async function setupRuntimeToolExecutor(
  input: SetupRuntimeToolExecutorInput,
): Promise<WiredToolExecutor> {
  const {
    workspaceRoot,
    spiritDataDir,
    sessionId,
    isDreamCollector,
    mcpService,
    toolExecutor,
    modelProfile,
    activeMcpProvider,
    webFetchEnabled,
    onFileChange,
  } = input;

  toolExecutor.setBackgroundTaskExposure(!isDreamCollector);

  if (!isDreamCollector) {
    // Kick off MCP discovery in the background so session creation and workspace switches
    // never block behind cold MCP server startups; turns and state exports await settlement.
    mcpService.ensureToolingCacheInBackground();
  }

  let currentApprovalLevel = input.approvalLevel;
  const fileChangeObserver: HostFileChangeObserver | undefined = isDreamCollector
    ? undefined
    : {
        async recordFileChange(change) {
          try {
            await toolExecutor.lspServiceSnapshot()?.syncFromRecordedChange(change);
          } finally {
            onFileChange?.(change);
          }
        },
      };
  const service = new NodeHostToolService(
    { workspaceRoot, spiritDataDir },
    {
      threadId: input.threadId,
      persistMedia: (bytes, extension) =>
        openSessionStore(spiritDataDir).saveHistoryMedia(sessionId, bytes, extension),
      mcp: createNoopMcpAdapter(),
      stores: {
        createTodoStore: (scope) =>
          createSessionTodoStore({ spiritDataDir, sessionId: scope.sessionId }),
      },
      ...(!fileChangeObserver
        ? {
            dreamScope: input.dreamScope!,
            ...(input.dreamSourceSession ? { dreamSourceSession: input.dreamSourceSession } : {}),
          }
        : {
            fileChangeObserver,
            todoScope: { sessionId },
          }),
      getApprovalLevel: () => currentApprovalLevel,
      ...(input.restrictFilesystemToWorkspace ? { restrictFilesystemToWorkspace: true } : {}),
    },
  );

  toolExecutor.setLocalHostService(adaptNodeHostToolService(service));
  toolExecutor.setModelProfile(modelProfile);
  toolExecutor.setActiveProvider(activeMcpProvider);
  toolExecutor.setWebFetchEnabled(webFetchEnabled);
  toolExecutor.setApprovalLevel(currentApprovalLevel);

  if (isDreamCollector) {
    toolExecutor.setDreamToolDefinitions(buildDreamHostToolDefinitions());
    toolExecutor.setDreamOnlyToolSurface(true);
    toolExecutor.setTodoToolDefinitions([]);
  } else {
    toolExecutor.setTodoToolDefinitions(buildTodoHostToolDefinitions());
    toolExecutor.setLspHostBindings({
      LspService,
      appendLspDiagnosticsAfterWriteIfNeeded,
    });
    await toolExecutor.setLspWorkspaceRoot(workspaceRoot);
  }

  return {
    service,
    fileChangeObserver,
    setApprovalLevel: (level: ApprovalLevel) => {
      currentApprovalLevel = level;
      toolExecutor.setApprovalLevel(level);
    },
    getApprovalLevel: () => currentApprovalLevel,
  };
}
