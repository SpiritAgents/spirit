import {
  buildDreamHostToolDefinitions,
  buildTodoHostToolDefinitions,
  LAZY_BUILT_IN_SERVER_DESKTOP,
  type ActiveMcpProviderContext,
  type HostToolDescriptionHint,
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
import { createAutomationContributedTool } from "@spiritagent/automations";
import { toBuiltInLazyToolIndexEntry } from "@spiritagent/automations/automation-host-tool";
import type { HostDreamScope, HostDreamSourceSessionRef } from "@spiritagent/automations/dreams";
import { appendLspDiagnosticsAfterWriteIfNeeded, LspService } from "@spiritagent/lsp";
import type { ResolvedModelProfile } from "@spiritagent/provider";
import { createSessionTodoStore } from "@spiritagent/sessions/store/todo-store";
import { createNoopMcpAdapter, NodeHostToolService } from "@spiritagent/tools";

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
      return {
        name: "read_file",
        path: request["path"],
        ...(typeof request["offset"] === "number" ? { offset: request["offset"] } : {}),
        ...(typeof request["limit"] === "number" ? { limit: request["limit"] } : {}),
      };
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
    saveGeneratedImage: (request) => service.saveGeneratedImage(request),
    saveGeneratedVideo: (request) => service.saveGeneratedVideo(request),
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
    resolveReadFilePath: (filePath) => service.resolveReadFilePath(filePath),
  };
}

export interface SetupRuntimeToolExecutorInput {
  workspaceRoot: string;
  spiritDataDir: string;
  sessionId: string;
  isDreamCollector: boolean;
  isSubagent: boolean;
  approvalLevel: ApprovalLevel;
  restrictFilesystemToWorkspace?: boolean;
  dreamScope?: HostDreamScope;
  dreamSourceSession?: HostDreamSourceSessionRef;
  mcpService: McpService;
  toolExecutor: HostToolExecutorProxy;
  modelProfile?: ResolvedModelProfile;
  activeMcpProvider?: ActiveMcpProviderContext;
  webFetchEnabled: boolean;
  hostToolDescriptionHints?: HostToolDescriptionHint[];
  getSubagentSelectors: () => string[];
  onCreatePlanRecorded: (resolvedPath: string) => void;
  onFileChange?: (change: unknown) => void;
}

export interface WiredToolExecutor {
  readonly service: NodeHostToolService;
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
    isSubagent,
    mcpService,
    toolExecutor,
    modelProfile,
    activeMcpProvider,
    webFetchEnabled,
    hostToolDescriptionHints,
    getSubagentSelectors,
    onCreatePlanRecorded,
    onFileChange,
  } = input;

  toolExecutor.setSubagentLanguageModelSelectorResolver(getSubagentSelectors);
  toolExecutor.setBackgroundTaskExposure(!isDreamCollector);
  toolExecutor.setSubagentExposure(!isSubagent);

  if (!isDreamCollector) {
    // Wait (bounded) for initial MCP discovery so LaunchSplash finishes with MCP catalogs
    // already populated, while subsequent sessions on the warm workspace return immediately.
    await mcpService.waitForInitialToolingCache();
  }

  let currentApprovalLevel = input.approvalLevel;
  const service = new NodeHostToolService(
    { workspaceRoot, spiritDataDir },
    {
      mcp: createNoopMcpAdapter(),
      stores: {
        createTodoStore: (scope) =>
          createSessionTodoStore({ spiritDataDir, sessionId: scope.sessionId }),
      },
      ...(isDreamCollector
        ? {
            dreamScope: input.dreamScope!,
            ...(input.dreamSourceSession ? { dreamSourceSession: input.dreamSourceSession } : {}),
          }
        : {
            fileChangeObserver: {
              async recordFileChange(change: unknown): Promise<void> {
                if (
                  typeof change === "object" &&
                  change !== null &&
                  (change as { toolName?: unknown }).toolName === "create_plan" &&
                  typeof (change as { resolvedPath?: unknown }).resolvedPath === "string"
                ) {
                  onCreatePlanRecorded((change as { resolvedPath: string }).resolvedPath);
                }
                await toolExecutor.lspServiceSnapshot()?.syncFromRecordedChange(change);
                onFileChange?.(change);
              },
            },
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
  if (hostToolDescriptionHints) {
    toolExecutor.setHostToolDescriptionHints(hostToolDescriptionHints);
  }
  toolExecutor.setApprovalLevel(currentApprovalLevel);

  if (isDreamCollector) {
    toolExecutor.setDreamToolDefinitions(buildDreamHostToolDefinitions());
    toolExecutor.setDreamOnlyToolSurface(true);
    toolExecutor.setTodoToolDefinitions([]);
  } else {
    toolExecutor.setTodoToolDefinitions(buildTodoHostToolDefinitions());
    toolExecutor.setBuiltInLazyTools([
      toBuiltInLazyToolIndexEntry(
        createAutomationContributedTool([]),
        LAZY_BUILT_IN_SERVER_DESKTOP,
      ),
    ]);
    toolExecutor.setLspHostBindings({
      LspService,
      appendLspDiagnosticsAfterWriteIfNeeded,
    });
    await toolExecutor.setLspWorkspaceRoot(workspaceRoot);
  }

  return {
    service,
    setApprovalLevel: (level: ApprovalLevel) => {
      currentApprovalLevel = level;
      toolExecutor.setApprovalLevel(level);
    },
    getApprovalLevel: () => currentApprovalLevel,
  };
}
