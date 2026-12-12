import path from "node:path";

import {
  APPLY_PATCH_HOST_TOOL_NAME,
  type PermissionMemoryTarget,
  type ToolApprovalRequest,
  type ToolDefinition,
} from "@spiritagent/agent-core";
import type {
  HostAskQuestionsQuestionSpec,
  HostAuthorizationDecision,
  HostBuiltinToolDefinitionEnvironment,
  HostBuiltinToolService,
  HostGeneratedImageFile,
  HostGeneratedImageSaveRequest,
  HostGeneratedVideoFile,
  HostGeneratedVideoSaveRequest,
  HostJsonValue,
  HostMcpAdapter,
  HostMcpStatusSnapshot,
  HostOperatingSystemInfo,
  HostTodoScope,
  HostToolExecutionOutput,
  HostToolModelCompatibilityProfile,
  HostToolRequest,
  HostToolRequestMetadata,
} from "@spiritagent/api/tools";
import type { HostAutomationDefinition } from "@spiritagent/automations";
import {
  CREATE_AUTOMATION_TOOL_NAME,
  type AutomationTriggerValidator,
} from "@spiritagent/automations/automation-host-tool";
import {
  createHostDreamStore,
  type HostDreamScope,
  type HostDreamSourceSessionRef,
  type HostDreamStore,
} from "@spiritagent/automations/dreams";
import type { InstructionDiscoveryContext } from "@spiritagent/instructions/storage";
import type { ApprovalLevel } from "@spiritagent/permissions/approval-level";
import { detectOperatingSystemInfo, detectShellForTools } from "@spiritagent/process/environment";
import type { HostFileChangeObserver } from "@spiritagent/workspace/file-rewind";

import { ToolApprovalController } from "./approval-descriptors.js";
import { executeCreateAutomation } from "./automation-tool.js";
import {
  executeApplyPatch,
  executeCreateFile,
  executeCreatePlan,
  executeDeleteFile,
  executeEditFile,
  executeReadFile,
  resolveReadFileTarget,
} from "./fs-tools.js";
import { saveGeneratedImage, saveGeneratedVideo } from "./media-tools.js";
import { parseFunctionCallRequest, parseToolCommand } from "./parse-requests.js";
import { executeGlob, executeLs, executeSearchFiles } from "./search-tools.js";
import { ShellToolController } from "./shell-tool.js";
import type { HostTodoToolStore, HostToolStorePorts } from "./stores.js";
import {
  createHostToolTextOutput,
  type HostAutomationCreateDefaults,
  type ToolServiceContext,
} from "./tool-service-context.js";
import { executeWebFetch } from "./web-fetch-tool.js";
import type { WebFetchDnsLookup } from "./web-fetch/index.js";

export * from "@spiritagent/api/tools";
export { detectOperatingSystemInfo, detectShellForTools };
export type { HostAutomationCreateDefaults, WebFetchDnsLookup };

export interface NodeHostToolServiceOptions {
  mcp?: HostMcpAdapter;
  fileChangeObserver?: HostFileChangeObserver;
  dreamScope?: HostDreamScope;
  dreamSourceSession?: HostDreamSourceSessionRef;
  todoScope?: HostTodoScope;
  stores?: HostToolStorePorts;
  getModelCompatibilityProfile?: () => HostToolModelCompatibilityProfile | undefined;
  getApprovalLevel?: () => ApprovalLevel;
  /** When true, restrict read_file/ls strictly to workspaceRoot + spiritDataDir internal logs and deny create_file/edit_file/delete_file/apply_patch outside workspaceRoot (including hard-linked inodes) even under bypass-approval. */
  restrictFilesystemToWorkspace?: boolean;
  getAutomationCreateDefaults?: () => HostAutomationCreateDefaults;
  validateAutomationTrigger?: AutomationTriggerValidator;
  onAutomationCreated?: (definition: HostAutomationDefinition) => void;
  /** Full tool list exposed to the model (builtin + MCP). Used for unknown-tool errors. */
  availableToolDefinitions?: () => readonly ToolDefinition[];
  /** Optional DNS lookup override for `web_fetch` target validation. */
  webFetchLookup?: WebFetchDnsLookup;
  /** Optional HTTP transport override for `web_fetch` (primarily for offline unit tests). */
  webFetchImpl?: typeof fetch;
}

export function createNoopMcpAdapter(): HostMcpAdapter {
  return {
    startBackgroundRefresh() {},
    statusSnapshot() {
      return {
        revision: 0,
        state: "idle",
        configuredServers: 0,
        loadedServers: 0,
        cachedTools: 0,
      };
    },
    async addServer() {
      throw new Error("MCP server management is not implemented for this host.");
    },
    async listServers() {
      return [];
    },
    async inspectServer() {
      throw new Error("MCP server inspection is not implemented for this host.");
    },
    async listTools() {
      return [];
    },
    async listResources() {
      return [];
    },
    async readResource() {
      throw new Error("MCP resource reading is not implemented for this host.");
    },
    async listCachedPrompts() {
      return [];
    },
    async listPrompts() {
      return [];
    },
    async getPrompt() {
      throw new Error("MCP prompt retrieval is not implemented for this host.");
    },
  };
}

export class NodeHostToolService<
  QuestionSpec = HostAskQuestionsQuestionSpec,
> implements HostBuiltinToolService<QuestionSpec> {
  private readonly serviceContext: ToolServiceContext;
  private readonly shellController: ShellToolController;
  private readonly approvalController: ToolApprovalController<QuestionSpec>;
  private readonly mcp: HostMcpAdapter;
  private readonly dreamStore: HostDreamStore | undefined;
  private readonly dreamSourceSession: HostDreamSourceSessionRef | undefined;
  private todoStore: HostTodoToolStore | undefined;
  private readonly createTodoStore: HostToolStorePorts["createTodoStore"] | undefined;
  private readonly requestMetadata = new WeakMap<object, HostToolRequestMetadata>();
  private availableToolDefinitions: (() => readonly ToolDefinition[]) | undefined;

  constructor(context: InstructionDiscoveryContext, options: NodeHostToolServiceOptions = {}) {
    const workspaceRoot = path.resolve(context.workspaceRoot);
    const spiritDataDir = path.resolve(context.spiritDataDir);

    this.serviceContext = {
      context,
      workspaceRoot,
      spiritDataDir,
      restrictFilesystemToWorkspace: options.restrictFilesystemToWorkspace === true,
      fileChangeObserver: options.fileChangeObserver,
      getModelCompatibilityProfile: options.getModelCompatibilityProfile,
      getApprovalLevel: options.getApprovalLevel,
      getAutomationCreateDefaults: options.getAutomationCreateDefaults,
      validateAutomationTrigger: options.validateAutomationTrigger,
      onAutomationCreated: options.onAutomationCreated,
      webFetchLookup: options.webFetchLookup,
      webFetchImpl: options.webFetchImpl,
      toolDefinitionEnvironment: () => this.toolDefinitionEnvironment(),
      requestMetadataFor: (request) =>
        typeof request === "object" && request !== null
          ? this.requestMetadata.get(request)
          : undefined,
    };

    this.shellController = new ShellToolController(this.serviceContext);
    this.approvalController = new ToolApprovalController<QuestionSpec>(this.serviceContext);
    this.mcp = options.mcp ?? createNoopMcpAdapter();
    this.dreamStore = options.dreamScope
      ? createHostDreamStore({ spiritDataDir, scope: options.dreamScope })
      : undefined;
    this.dreamSourceSession = options.dreamSourceSession;
    this.createTodoStore = options.stores?.createTodoStore;
    this.todoStore = options.todoScope ? this.createTodoStore?.(options.todoScope) : undefined;
    this.availableToolDefinitions = options.availableToolDefinitions;
  }

  bindAvailableToolDefinitions(provider: () => readonly ToolDefinition[]): void {
    this.availableToolDefinitions = provider;
  }

  setTodoScope(todoScope: HostTodoScope | undefined): void {
    this.todoStore = todoScope ? this.createTodoStore?.(todoScope) : undefined;
  }

  toolDefinitionEnvironment(): HostBuiltinToolDefinitionEnvironment {
    return detectShellForTools();
  }

  operatingSystemInfo(): HostOperatingSystemInfo {
    return detectOperatingSystemInfo();
  }

  async parseCommand(message: string): Promise<HostToolRequest<QuestionSpec>> {
    return parseToolCommand<QuestionSpec>(message);
  }

  async requestFromFunctionCall(
    name: string,
    argumentsJson: string,
  ): Promise<HostToolRequest<QuestionSpec>> {
    return parseFunctionCallRequest<QuestionSpec>(
      name,
      argumentsJson,
      () => this.availableToolDefinitions?.() ?? [],
    );
  }

  async authorize(
    request: HostToolRequest<QuestionSpec>,
  ): Promise<HostAuthorizationDecision<QuestionSpec>> {
    return this.approvalController.authorize(request);
  }

  /**
   * Structured approval descriptor for a call the host would auto-allow, used to enrich
   * hook-gated approvals with the same rich form (ToolExecutor.describeApproval). Best-effort:
   * unresolvable paths or unknown tools return undefined and the hook message stands alone.
   */
  async describeApproval(
    request: HostToolRequest<QuestionSpec>,
  ): Promise<ToolApprovalRequest | undefined> {
    return this.approvalController.describeApproval(request);
  }

  async rememberApproval(
    target: PermissionMemoryTarget,
    scope: "session" | "config",
  ): Promise<void> {
    return this.approvalController.rememberApproval(target, scope);
  }

  async execute(request: HostToolRequest<QuestionSpec>): Promise<HostToolExecutionOutput | string> {
    switch (request.name) {
      case "finish_task":
        return createHostToolTextOutput(request.summary?.trim() || "Task marked complete.");
      case "delay":
      case "stop_task":
        throw new Error(`${request.name} requires the session task runtime.`);
      case "shell": {
        const shellMetadata = this.serviceContext.requestMetadataFor(request);
        return this.shellController.executeShell(request.command, {
          ...(shellMetadata?.onOutputChunk ? { onOutputChunk: shellMetadata.onOutputChunk } : {}),
          ...(shellMetadata?.toolCallId ? { toolCallId: shellMetadata.toolCallId } : {}),
          ...(shellMetadata?.signal ? { signal: shellMetadata.signal } : {}),
        });
      }
      case "web_fetch":
        return executeWebFetch(this.serviceContext, request.url);
      case "ls":
        return executeLs(request.path);
      case "glob":
        return executeGlob(this.serviceContext, request.pattern, (options) =>
          this.approvalController.createReadFileExclusionPredicate(options),
        );
      case "read_file":
        return executeReadFile(this.serviceContext, request.path, request.offset, request.limit);
      case "grep":
        return executeSearchFiles(
          this.serviceContext,
          request.pattern,
          (options) => this.approvalController.createReadFileExclusionPredicate(options),
          {
            ...(request.caseInsensitive !== undefined
              ? { caseInsensitive: request.caseInsensitive }
              : {}),
            ...(request.glob !== undefined ? { glob: request.glob } : {}),
            ...(request.outputMode !== undefined ? { outputMode: request.outputMode } : {}),
            ...(request.headLimit !== undefined ? { headLimit: request.headLimit } : {}),
            ...(request.offset !== undefined ? { offset: request.offset } : {}),
            ...(request.lineNumbers !== undefined ? { lineNumbers: request.lineNumbers } : {}),
            ...(request.afterContext !== undefined ? { afterContext: request.afterContext } : {}),
            ...(request.beforeContext !== undefined
              ? { beforeContext: request.beforeContext }
              : {}),
            ...(request.contextLines !== undefined ? { contextLines: request.contextLines } : {}),
            ...(request.fileType !== undefined ? { fileType: request.fileType } : {}),
            ...(request.includeIgnored !== undefined
              ? { includeIgnored: request.includeIgnored }
              : {}),
            ...(request.multiline !== undefined ? { multiline: request.multiline } : {}),
          },
        );
      case "subagent":
        throw new Error(
          "subagent must be handled by the Agent runtime, not the built-in host tool executor",
        );
      case "generate_image":
        throw new Error(
          "generate_image must be handled by the Agent runtime, not the built-in host tool executor",
        );
      case "generate_video":
        throw new Error(
          "generate_video must be handled by the Agent runtime, not the built-in host tool executor",
        );
      case "ask_questions":
        throw new Error(
          "ask_questions must be suspended by the runtime for user input, not executed directly",
        );
      case "create_file":
        return executeCreateFile(this.serviceContext, request);
      case "create_plan":
        return executeCreatePlan(this.serviceContext, request);
      case CREATE_AUTOMATION_TOOL_NAME:
        return executeCreateAutomation(this.serviceContext, request);
      case "edit_file":
        return executeEditFile(this.serviceContext, request);
      case "delete_file":
        return executeDeleteFile(this.serviceContext, request);
      case APPLY_PATCH_HOST_TOOL_NAME:
        return executeApplyPatch(this.serviceContext, request);
      case "dream_list":
        return JSON.stringify({
          dreams: await this.requireDreamStore().list({
            includeDeleted: request.include_deleted,
            includeExpired: request.include_expired,
          }),
        });
      case "dream_read": {
        const dream = await this.requireDreamStore().read(request.id);
        if (!dream) {
          throw new Error(`Dream not found: ${request.id}`);
        }
        return JSON.stringify({ dream });
      }
      case "dream_record":
        return JSON.stringify({
          dream: await this.requireDreamStore().record({
            title: request.title,
            summary: request.summary,
            ...(request.details ? { details: request.details } : {}),
            tags: request.tags,
            ...(this.dreamSourceSession ? { sourceSession: this.dreamSourceSession } : {}),
          }),
        });
      case "dream_update":
        return JSON.stringify({
          dream: await this.requireDreamStore().update({
            id: request.id,
            ...(request.title ? { title: request.title } : {}),
            ...(request.summary ? { summary: request.summary } : {}),
            ...(request.details ? { details: request.details } : {}),
            ...(request.tags !== undefined ? { tags: request.tags } : {}),
            ...(this.dreamSourceSession ? { sourceSession: this.dreamSourceSession } : {}),
          }),
        });
      case "dream_delete":
        return JSON.stringify({
          dream: await this.requireDreamStore().delete(request.id, request.reason),
        });
      case "todo_list":
        return JSON.stringify({
          todos: await this.requireTodoStore().listItems({
            includeCompleted: request.include_completed,
          }),
        });
      case "todo_write":
        return JSON.stringify({
          todos: await this.requireTodoStore().write(request.todos),
        });
    }
  }

  async saveGeneratedImage(
    request: HostGeneratedImageSaveRequest,
  ): Promise<HostGeneratedImageFile> {
    return saveGeneratedImage(this.serviceContext.spiritDataDir, request);
  }

  async saveGeneratedVideo(
    request: HostGeneratedVideoSaveRequest,
  ): Promise<HostGeneratedVideoFile> {
    return saveGeneratedVideo(this.serviceContext.spiritDataDir, request);
  }

  /** Canonical absolute path `read_file` would read for `input`. */
  async resolveReadFilePath(input: string): Promise<string> {
    return (await resolveReadFileTarget(this.serviceContext, input)).canonicalPath;
  }

  attachRequestMetadata(
    request: HostToolRequest<QuestionSpec>,
    metadata: HostToolRequestMetadata,
  ): HostToolRequest<QuestionSpec> {
    if (typeof request === "object" && request !== null) {
      this.requestMetadata.set(request, metadata);
    }
    return request;
  }

  shouldExecuteInBackground(request: HostToolRequest<QuestionSpec>): boolean {
    return request.name === "shell" || request.name === "web_fetch";
  }

  abortRunningShell(): void {
    this.shellController.abortRunningShell();
  }

  abortShell(toolCallId: string): boolean {
    return this.shellController.abortShell(toolCallId);
  }

  backgroundStatusText(request: HostToolRequest<QuestionSpec>): string | undefined {
    // Status is shown on the tool card; do not mirror into thinking aux.
    void request;
    return undefined;
  }

  startMcpBackgroundRefresh(): void {
    this.mcp.startBackgroundRefresh();
  }

  mcpStatusSnapshot(): HostMcpStatusSnapshot {
    return this.mcp.statusSnapshot();
  }

  async addMcpServer(name: string, config: HostJsonValue): Promise<string> {
    return this.mcp.addServer(name, config);
  }

  async listMcpServers(): Promise<unknown[]> {
    return this.mcp.listServers();
  }

  async inspectMcpServer(name: string): Promise<unknown> {
    return this.mcp.inspectServer(name);
  }

  async listMcpTools(name: string): Promise<unknown[]> {
    return this.mcp.listTools(name);
  }

  async listMcpResources(name: string): Promise<unknown[]> {
    return this.mcp.listResources(name);
  }

  async readMcpResource(name: string, uri: string): Promise<HostJsonValue> {
    return this.mcp.readResource(name, uri);
  }

  async listCachedMcpPrompts(name: string): Promise<unknown[]> {
    return this.mcp.listCachedPrompts(name);
  }

  async listMcpPrompts(name: string): Promise<unknown[]> {
    return this.mcp.listPrompts(name);
  }

  async getMcpPrompt(name: string, prompt: string, argsJson?: string): Promise<HostJsonValue> {
    return this.mcp.getPrompt(name, prompt, argsJson);
  }

  private requireDreamStore(): HostDreamStore {
    if (!this.dreamStore) {
      throw new Error("Dream scope is not configured for this host.");
    }
    return this.dreamStore;
  }

  private requireTodoStore(): HostTodoToolStore {
    if (!this.todoStore) {
      throw new Error("Todo scope is not configured for this host.");
    }
    return this.todoStore;
  }
}
