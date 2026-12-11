import {
  buildDreamHostToolDefinitions,
  buildTodoHostToolDefinitions,
  LAZY_BUILT_IN_SERVER_DESKTOP,
  type ActiveMcpProviderContext,
  type HostToolDescriptionHint,
  type McpService,
} from "@spiritagent/agent-core";
import type {
  HostToolExecutorProxy,
  LocalHostToolService,
  LspHostBindings,
} from "@spiritagent/agent-core/host-bridge";
import type { ApprovalLevel } from "@spiritagent/api/approval-level";
import { createAutomationContributedTool } from "@spiritagent/automations";
import { toBuiltInLazyToolIndexEntry } from "@spiritagent/automations/automation-host-tool";
import type { HostDreamScope, HostDreamSourceSessionRef } from "@spiritagent/automations/dreams";
import { appendLspDiagnosticsAfterWriteIfNeeded, LspService } from "@spiritagent/lsp";
import type { ResolvedModelProfile } from "@spiritagent/provider";
import { createSessionTodoStore } from "@spiritagent/sessions/store/todo-store";
import { createNoopMcpAdapter, NodeHostToolService } from "@spiritagent/tools";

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

  toolExecutor.setLocalHostService(service as unknown as LocalHostToolService);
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
    // The bridge passes these via a loosely-typed dynamic import; with static
    // imports the nominal types diverge slightly (structurally compatible).
    toolExecutor.setLspHostBindings({
      LspService,
      appendLspDiagnosticsAfterWriteIfNeeded,
    } as unknown as LspHostBindings);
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
