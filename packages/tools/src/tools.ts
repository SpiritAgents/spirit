import { randomUUID } from "node:crypto";
import { product } from "@spiritagent/product";
import { existsSync, lstatSync, readlinkSync, realpathSync } from "node:fs";
import { lstat, mkdir, readdir, readFile, realpath, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { detectOperatingSystemInfo, detectShellForTools } from "@spiritagent/process/environment";

import { glob as globPaths } from "glob";

import {
  APPLY_PATCH_HOST_TOOL_NAME,
  decodeUtf8,
  encodeUtf8,
  parseBackgroundOptions,
  parseDelayRequest,
  sliceUtf8Head,
  throwUnknownToolError,
  toolNamesFromDefinitions,
  type JsonValue,
  type PermissionMemoryTarget,
  type ToolApprovalFileDiffPreview,
  type ToolApprovalRequest,
  type ToolExecutionFileChangeDiff,
} from "@spiritagent/agent-core";

import { applyDiff } from "@spiritagent/workspace/apply-diff";
import {
  APPROVAL_FILE_PREVIEW_MAX_BYTES,
  buildApprovalFileContentPreview,
  buildApprovalFileDiffPreview,
  type ApprovalFileDiffPreviewSource,
} from "@spiritagent/permissions/approval-file-preview";
import { GREP_TOOL_MAX_MATCHES, formatGrepToolOutput, runRipgrepSearch } from "./ripgrep-search.js";
import { sessionFilesRoot, webViewDownloadsRoot } from "@spiritagent/config/data-paths";
import { runShell } from "@spiritagent/process/shell-execution";
import {
  readHostFileSnapshot,
  type HostFileChangeKind,
  type HostFileChangeObserver,
  type HostFileChangeRequestSummary,
  type HostRecordedFileChange,
} from "@spiritagent/workspace/file-rewind";
import {
  CREATE_AUTOMATION_TOOL_NAME,
  deriveAutomationTitle,
  parseCreateAutomationApprovalLevel,
  parseCreateAutomationTriggerInput,
  type AutomationTriggerToolInput,
  type AutomationTriggerValidator,
} from "@spiritagent/automations/automation-host-tool";
import {
  createHostAutomationStore,
  formatTriggerLabel,
  normalizeAutomationTrigger,
  type HostAutomationDefinition,
  type HostAutomationTrigger,
} from "@spiritagent/automations";
import type { EffortToken } from "@spiritagent/provider";
import type { ModelRef } from "@spiritagent/config";
import {
  resolveInstructionPaths,
  type InstructionDiscoveryContext,
} from "@spiritagent/instructions/storage";
import { isPathUnderPlansDir, resolvePlanFilePath } from "@spiritagent/instructions/plans";
import {
  createHostDreamStore,
  type HostDreamScope,
  type HostDreamStore,
  type HostDreamSourceSessionRef,
} from "@spiritagent/automations/dreams";
import type { HostTodoToolStore, HostToolStorePorts } from "./stores.js";
import {
  detectSupportedImageFile,
  hasSupportedImageExtension,
} from "@spiritagent/workspace/image-file-support";
import {
  GENERATED_IMAGES_DIR,
  GENERATED_VIDEOS_DIR,
  generatedDirForKind,
  generatedImageMarkdownRef,
  generatedVideoMarkdownRef,
  parseManagedGeneratedAssetReference,
} from "@spiritagent/workspace/managed-generated-asset";
import {
  detectSupportedVideoFile,
  hasSupportedVideoExtension,
} from "@spiritagent/workspace/video-file-support";
import { filterWorkspaceFilePathsByIgnore } from "@spiritagent/workspace/workspace-ignore";
import type { PermissionConfig } from "@spiritagent/config/credentials";
import {
  createPermissionConfigLoader,
  evaluateReadFilePermission,
  evaluateShellPermission,
  savePermissionRule,
  type PermissionConfigLoadResult,
} from "@spiritagent/permissions";
import { buildShellToolResult, serializeShellToolResult } from "@spiritagent/agent-core";
import {
  convertFetchedPageToToolText,
  fetchValidatedWebResponse,
  readResponseBodyWithLimit,
  WEB_FETCH_ACCEPT_HEADER,
  WEB_FETCH_MAX_IMAGE_BYTES,
  WEB_FETCH_MAX_TEXT_BYTES,
  WEB_FETCH_TIMEOUT_MS,
  WEB_FETCH_USER_AGENT,
  type WebFetchDnsLookup,
} from "./web-fetch/index.js";
export type { WebFetchDnsLookup };
import { normalizeMimeType } from "./web-fetch/resolve-url.js";

/** Safety cap on UTF-8 bytes returned by a single `read_file` call (stays well under the 4 MiB sandbox boundary). */
export const MAX_READ_FILE_BYTES_DEFAULT = 2 * 1024 * 1024;
const WEB_FETCH_IMAGE_CACHE_DIR = "tool-web-fetch-images";
const WEB_FETCH_IMAGE_RETENTION_MS = 24 * 60 * 60 * 1000;
const WEB_FETCH_IMAGE_CACHE_MAX_FILES = 128;

const SEARCH_IGNORE_DIR_NAMES = new Set([".git", "target", "node_modules"]);

export * from "@spiritagent/api/tools";
import type {
  ApplyPatchOperation,
  GrepToolOutputMode,
  HostAskQuestionsOptionSpec,
  HostAskQuestionsQuestionSpec,
  HostAuthorizationDecision,
  HostBuiltinToolDefinitionEnvironment,
  HostBuiltinToolService,
  HostFileToolRequest,
  HostGeneratedImageFile,
  HostGeneratedImageSaveRequest,
  HostGeneratedVideoFile,
  HostGeneratedVideoSaveRequest,
  HostJsonObject,
  HostJsonValue,
  HostMcpAdapter,
  HostMcpStatusSnapshot,
  HostOperatingSystemInfo,
  HostTodoItem,
  HostTodoScope,
  HostToolContentPart,
  HostToolExecutionOutput,
  HostToolModelCompatibilityProfile,
  HostToolRequest,
  HostToolRequestMetadata,
  HostToolTextContentPart,
  HostWritableFileToolRequest,
} from "@spiritagent/api/tools";

interface ResolvedReadFileTarget {
  canonicalPath: string;
  displayPath: string;
  managed: boolean;
}

function createHostToolTextOutput(text: string): HostToolExecutionOutput {
  return createHostToolOutput(text);
}

/**
 * Attaches the exact before/after pair of an apply_patch write to the tool output, so hosts can
 * render a real diff on the completed tool card. Over-sized sides drop the payload; the card
 * then falls back to reconstructing the diff from the patch text.
 */
function hostOutputWithFileChangeDiff(
  summaryText: string,
  fileChangeDiff: ToolExecutionFileChangeDiff,
): HostToolExecutionOutput {
  const output = createHostToolTextOutput(summaryText);
  const encoder = new TextEncoder();
  if (
    encoder.encode(fileChangeDiff.before).length > APPROVAL_FILE_PREVIEW_MAX_BYTES ||
    encoder.encode(fileChangeDiff.after).length > APPROVAL_FILE_PREVIEW_MAX_BYTES
  ) {
    return output;
  }
  return { ...output, hostUi: { fileChangeDiff } };
}

function createHostToolOutput(
  summaryText: string,
  extraContent: HostToolContentPart[] = [],
): HostToolExecutionOutput {
  return {
    content: [
      ...(summaryText.length > 0
        ? [{ type: "text", text: summaryText } satisfies HostToolTextContentPart]
        : []),
      ...extraContent,
    ],
    summaryText,
  };
}

import type { ApprovalLevel } from "@spiritagent/permissions/approval-level";

export interface HostAutomationCreateDefaults {
  workspaceRoot: string;
  modelRef: ModelRef;
  effort?: EffortToken;
}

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
  availableToolDefinitions?: () => JsonValue;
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

export { detectOperatingSystemInfo, detectShellForTools };

export class NodeHostToolService<
  QuestionSpec = HostAskQuestionsQuestionSpec,
> implements HostBuiltinToolService<QuestionSpec> {
  private readonly workspaceRoot: string;
  private readonly spiritDataDir: string;
  private readonly mcp: HostMcpAdapter;
  private readonly fileChangeObserver: HostFileChangeObserver | undefined;
  private readonly dreamStore: HostDreamStore | undefined;
  private readonly dreamSourceSession: HostDreamSourceSessionRef | undefined;
  private todoStore: HostTodoToolStore | undefined;
  private readonly createTodoStore: HostToolStorePorts["createTodoStore"] | undefined;
  private readonly permissionConfigLoader: () => PermissionConfigLoadResult;
  private lastLoggedPermissionWarnings: string[] | undefined;
  /** Session-scoped remembered approvals; keys from {@link sessionApprovalKey}. */
  private readonly sessionApprovals = new Set<string>();
  private readonly requestMetadata = new WeakMap<object, HostToolRequestMetadata>();
  private readonly activeShellKills = new Map<string, () => void>();
  private availableToolDefinitions: (() => JsonValue) | undefined;
  private readonly restrictFilesystemToWorkspace: boolean;
  private readonly webFetchLookup: WebFetchDnsLookup | undefined;
  private readonly webFetchImpl: typeof fetch | undefined;

  constructor(
    private readonly context: InstructionDiscoveryContext,
    options: NodeHostToolServiceOptions = {},
  ) {
    this.workspaceRoot = path.resolve(context.workspaceRoot);
    this.spiritDataDir = path.resolve(context.spiritDataDir);
    this.permissionConfigLoader = createPermissionConfigLoader(this.spiritDataDir);
    this.mcp = options.mcp ?? createNoopMcpAdapter();
    this.fileChangeObserver = options.fileChangeObserver;
    this.dreamStore = options.dreamScope
      ? createHostDreamStore({ spiritDataDir: this.spiritDataDir, scope: options.dreamScope })
      : undefined;
    this.dreamSourceSession = options.dreamSourceSession;
    this.createTodoStore = options.stores?.createTodoStore;
    this.todoStore = options.todoScope ? this.createTodoStore?.(options.todoScope) : undefined;
    this.getModelCompatibilityProfile = options.getModelCompatibilityProfile;
    this.getApprovalLevel = options.getApprovalLevel;
    this.restrictFilesystemToWorkspace = options.restrictFilesystemToWorkspace === true;
    this.getAutomationCreateDefaults = options.getAutomationCreateDefaults;
    this.validateAutomationTrigger = options.validateAutomationTrigger;
    this.onAutomationCreated = options.onAutomationCreated;
    this.availableToolDefinitions = options.availableToolDefinitions;
    this.webFetchLookup = options.webFetchLookup;
    this.webFetchImpl = options.webFetchImpl;
  }

  private readonly getModelCompatibilityProfile:
    | (() => HostToolModelCompatibilityProfile | undefined)
    | undefined;

  private readonly getApprovalLevel: (() => ApprovalLevel) | undefined;

  private readonly getAutomationCreateDefaults: (() => HostAutomationCreateDefaults) | undefined;

  private readonly validateAutomationTrigger: AutomationTriggerValidator | undefined;

  private readonly onAutomationCreated:
    | ((definition: HostAutomationDefinition) => void)
    | undefined;

  bindAvailableToolDefinitions(provider: () => JsonValue): void {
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
    const raw = message.startsWith("/tool") ? message.slice("/tool".length).trim() : "";
    if (!raw) {
      throw new Error(
        "Usage:\n/tool shell <command>\n/tool web <url>\n/tool ls <absolute-dir>\n/tool glob <pattern>\n/tool read <path> [start] [end]\n/tool search <query>",
      );
    }

    const tokens = tokenize(raw);
    const subcommand = tokens[0];
    if (!subcommand) {
      throw new Error("Missing subcommand");
    }

    switch (subcommand) {
      case "shell": {
        const command = raw.slice("shell".length).trim();
        if (!command) {
          throw new Error("Usage: /tool shell <command>");
        }
        return {
          name: "shell",
          command,
          reason: "Manually executed by user",
        };
      }
      case "web":
        if (tokens.length < 2) {
          throw new Error("Usage: /tool web <url>");
        }
        return { name: "web_fetch", url: tokens[1]! };
      case "ls":
        if (tokens.length < 2) {
          throw new Error("Usage: /tool ls <absolute-dir>");
        }
        return { name: "ls", path: tokens[1]! };
      case "glob": {
        const pattern = raw.slice("glob".length).trim();
        if (!pattern) {
          throw new Error("Usage: /tool glob <pattern>");
        }
        return { name: "glob", pattern };
      }
      case "read": {
        if (tokens.length < 2) {
          throw new Error("Usage: /tool read <path> [offset] [limit]");
        }
        const offset = parseOptionalManualLine(tokens[2], "offset");
        const limit = parseOptionalManualLine(tokens[3], "limit");
        return {
          name: "read_file",
          path: tokens[1]!,
          ...(offset !== undefined ? { offset } : {}),
          ...(limit !== undefined ? { limit } : {}),
        };
      }
      case "search": {
        const pattern = raw.slice("search".length).trim();
        if (!pattern) {
          throw new Error("Usage: /tool search <pattern>");
        }
        return {
          name: "grep",
          pattern,
        };
      }
      default:
        throw new Error(
          `Unknown /tool subcommand: ${subcommand}\nAvailable: shell | web | list | glob | read | search`,
        );
    }
  }

  async requestFromFunctionCall(
    name: string,
    argumentsJson: string,
  ): Promise<HostToolRequest<QuestionSpec>> {
    const parsed = parseJsonObject(argumentsJson);

    switch (name) {
      case "finish_task": {
        const summary = optionalStringStrict(parsed, "summary");
        return {
          name,
          ...(summary ? { summary } : {}),
        };
      }
      case "shell": {
        const background = parseBackgroundOptions(parsed.background);
        return {
          name,
          reason: requiredString(parsed, "reason"),
          command: requiredString(parsed, "command"),
          ...(background !== undefined ? { background } : {}),
        };
      }
      case "delay":
        return { name, ...parseDelayRequest(parsed) };
      case "stop_task":
        return { name, task_id: requiredString(parsed, "task_id") };
      case "web_fetch":
        return {
          name,
          url: requiredString(parsed, "url"),
        };
      case "ls":
        return {
          name,
          path: requiredString(parsed, "path"),
        };
      case "glob":
        return {
          name,
          pattern: requiredString(parsed, "pattern"),
        };
      case "read_file": {
        const offset = optionalPositiveInt(parsed, "offset");
        const limit = optionalPositiveInt(parsed, "limit");
        return {
          name,
          path: requiredString(parsed, "path"),
          ...(offset !== undefined ? { offset } : {}),
          ...(limit !== undefined ? { limit } : {}),
        };
      }
      case "grep": {
        const caseInsensitive = optionalBoolean(parsed, "-i");
        const glob = optionalStringStrict(parsed, "glob");
        const outputMode = optionalGrepOutputMode(parsed, "output_mode");
        const headLimit = optionalPositiveInt(parsed, "head_limit");
        const offset = optionalNonNegativeInt(parsed, "offset");
        const lineNumbers = optionalBoolean(parsed, "-n");
        const afterContext = optionalNonNegativeInt(parsed, "-A");
        const beforeContext = optionalNonNegativeInt(parsed, "-B");
        const contextLines = optionalNonNegativeInt(parsed, "-C");
        const fileType = optionalStringStrict(parsed, "type");
        const includeIgnored = optionalBoolean(parsed, "include_ignored");
        const multiline = optionalBoolean(parsed, "multiline");
        return {
          name,
          pattern: requiredString(parsed, "pattern"),
          ...(caseInsensitive !== undefined ? { caseInsensitive } : {}),
          ...(glob ? { glob } : {}),
          ...(outputMode !== undefined ? { outputMode } : {}),
          ...(headLimit !== undefined ? { headLimit } : {}),
          ...(offset !== undefined ? { offset } : {}),
          ...(lineNumbers !== undefined ? { lineNumbers } : {}),
          ...(afterContext !== undefined ? { afterContext } : {}),
          ...(beforeContext !== undefined ? { beforeContext } : {}),
          ...(contextLines !== undefined ? { contextLines } : {}),
          ...(fileType ? { fileType } : {}),
          ...(includeIgnored !== undefined ? { includeIgnored } : {}),
          ...(multiline !== undefined ? { multiline } : {}),
        };
      }
      case "subagent": {
        const model = optionalStringStrict(parsed, "model");
        const worktree = optionalBoolean(parsed, "worktree");
        const sessionId = optionalStringStrict(parsed, "session_id");
        const background = parseBackgroundOptions(parsed.background);
        return {
          name,
          prompt: requiredString(parsed, "prompt"),
          ...(model !== undefined ? { model } : {}),
          ...(sessionId !== undefined ? { sessionId } : {}),
          ...(worktree === true ? { worktree: true } : {}),
          ...(background !== undefined ? { background } : {}),
        };
      }
      case "generate_image": {
        const size = optionalStringStrict(parsed, "size");
        const count = optionalPositiveInt(parsed, "count");
        const outputFormat = optionalStringStrict(parsed, "output_format");
        if (
          outputFormat !== undefined &&
          outputFormat !== "webp" &&
          outputFormat !== "png" &&
          outputFormat !== "jpeg"
        ) {
          throw new Error("Field output_format must be webp, png, or jpeg");
        }
        const reasoningStrength = optionalStringStrict(parsed, "reasoning_strength");
        if (
          reasoningStrength !== undefined &&
          reasoningStrength !== "low" &&
          reasoningStrength !== "high"
        ) {
          throw new Error("Field reasoning_strength must be low or high");
        }
        const responseFormat = optionalStringStrict(parsed, "response_format");
        if (
          responseFormat !== undefined &&
          responseFormat !== "b64_json" &&
          responseFormat !== "url"
        ) {
          throw new Error("Field response_format must be b64_json or url");
        }
        const referenceImages = optionalStringArrayStrict(parsed, "reference_images");
        return {
          name,
          prompt: requiredString(parsed, "prompt"),
          ...(size ? { size } : {}),
          ...(count !== undefined ? { count } : {}),
          ...(outputFormat !== undefined ? { output_format: outputFormat } : {}),
          ...(reasoningStrength !== undefined ? { reasoning_strength: reasoningStrength } : {}),
          ...(responseFormat !== undefined ? { response_format: responseFormat } : {}),
          ...(referenceImages.length > 0 ? { reference_images: referenceImages } : {}),
        };
      }
      case "generate_video": {
        const duration = optionalPositiveInt(parsed, "duration");
        const aspectRatio = optionalStringStrict(parsed, "aspect_ratio");
        const resolution = optionalStringStrict(parsed, "resolution");
        return {
          name,
          prompt: requiredString(parsed, "prompt"),
          ...(duration !== undefined ? { duration } : {}),
          ...(aspectRatio ? { aspect_ratio: aspectRatio } : {}),
          ...(resolution ? { resolution } : {}),
        };
      }
      case "ask_questions":
        return parseAskQuestionsRequest(parsed) as HostToolRequest<QuestionSpec>;
      case "create_file":
        return {
          name,
          path: requiredString(parsed, "path"),
          content: requiredString(parsed, "content"),
        };
      case "create_plan":
        return {
          name,
          plan_name: requiredString(parsed, "name"),
          content: requiredString(parsed, "content"),
        };
      case CREATE_AUTOMATION_TOOL_NAME: {
        const overview = requiredString(parsed, "overview");
        const explicitTitle = optionalStringStrict(parsed, "title");
        return {
          name: CREATE_AUTOMATION_TOOL_NAME,
          title: deriveAutomationTitle(overview, explicitTitle),
          overview,
          trigger: parseCreateAutomationTriggerInput(parsed) as HostAutomationTrigger,
          approval_level: parseCreateAutomationApprovalLevel(parsed.approval_level),
        };
      }
      case "edit_file":
        return {
          name,
          path: requiredString(parsed, "path"),
          old_text: requiredString(parsed, "old_text"),
          new_text: requiredString(parsed, "new_text"),
        };
      case "delete_file":
        return {
          name,
          path: requiredString(parsed, "path"),
        };
      case APPLY_PATCH_HOST_TOOL_NAME:
        return {
          name: APPLY_PATCH_HOST_TOOL_NAME,
          operation: parseApplyPatchOperation(parsed),
        };
      case "dream_list":
        return {
          name,
          include_deleted: optionalBoolean(parsed, "include_deleted") ?? false,
          include_expired: optionalBoolean(parsed, "include_expired") ?? false,
        };
      case "dream_read":
        return {
          name,
          id: requiredString(parsed, "id"),
        };
      case "dream_record": {
        const details = optionalStringStrict(parsed, "details");
        return {
          name,
          title: requiredString(parsed, "title"),
          summary: requiredString(parsed, "summary"),
          ...(details ? { details } : {}),
          tags: optionalStringArrayStrict(parsed, "tags"),
        };
      }
      case "dream_update": {
        const title = optionalStringStrict(parsed, "title");
        const summary = optionalStringStrict(parsed, "summary");
        const details = optionalStringStrict(parsed, "details");
        const tags = optionalStringArrayPatch(parsed, "tags");
        return {
          name,
          id: requiredString(parsed, "id"),
          ...(title ? { title } : {}),
          ...(summary ? { summary } : {}),
          ...(details ? { details } : {}),
          ...(tags !== undefined ? { tags } : {}),
        };
      }
      case "dream_delete":
        return {
          name,
          id: requiredString(parsed, "id"),
          reason: requiredString(parsed, "reason"),
        };
      case "todo_list":
        return {
          name,
          include_completed: optionalBoolean(parsed, "include_completed") ?? true,
        };
      case "todo_write":
        return {
          name,
          todos: parseTodoWriteItems(parsed),
        };
      default:
        throwUnknownToolError(
          name,
          toolNamesFromDefinitions(this.resolveAvailableToolDefinitions()),
        );
    }
  }

  async authorize(
    request: HostToolRequest<QuestionSpec>,
  ): Promise<HostAuthorizationDecision<QuestionSpec>> {
    const bypassHighRiskApproval =
      this.getApprovalLevel?.() === "bypass-approval" && request.name !== "ask_questions";
    // shell / ls / read_file evaluate permission rules first and fold the
    // bypass themselves: a deny rule is absolute and must win over
    // bypass-approval, so these tools never short-circuit here. File-write
    // tools also check Spirit data directory protections before folding bypass.
    if (
      bypassHighRiskApproval &&
      request.name !== "shell" &&
      request.name !== "ls" &&
      request.name !== "read_file" &&
      request.name !== "create_file" &&
      request.name !== "edit_file" &&
      request.name !== "delete_file" &&
      request.name !== APPLY_PATCH_HOST_TOOL_NAME
    ) {
      return { kind: "allowed" };
    }

    switch (request.name) {
      case "finish_task":
      case "delay":
      case "stop_task":
      case "glob":
      case "grep":
      case "subagent":
      case "generate_image":
      case "generate_video":
        return { kind: "allowed" };
      case "ask_questions":
        return {
          kind: "need-questions",
          questions: {
            ...(request.title ? { title: request.title } : {}),
            questions: request.questions,
          },
        };
      case "shell": {
        const metadata = this.requestMetadataFor(request);
        const evaluation = evaluateShellPermission(
          request.command,
          this.loadPermissionRules().shell ?? {},
        );
        // Deny is absolute: bypass-approval, userInitiated and session memory
        // never override it.
        if (evaluation.verdict === "deny") {
          const segment = evaluation.segments?.find((candidate) => candidate.verdict === "deny");
          return {
            kind: "denied",
            reason: `command segment "${segment?.segment ?? request.command}" matched deny rule "${evaluation.matched?.pattern ?? ""}" in permission.shell`,
          };
        }
        if (
          this.sessionApprovals.has(sessionApprovalKey({ kind: "shell", command: request.command }))
        ) {
          return { kind: "allowed" };
        }
        if (evaluation.verdict === "allow") {
          return { kind: "allowed" };
        }
        // Verdict "ask": an explicit ask rule, no matching rule (fail-safe), or
        // a command line the splitter could not parse (also fail-safe ask).
        if (bypassHighRiskApproval || metadata?.userInitiated) {
          return { kind: "allowed" };
        }
        return {
          kind: "need-approval",
          approval: this.describeShellApproval(request),
          rememberTarget: { kind: "shell", command: request.command },
        };
      }
      case "web_fetch":
        return {
          kind: "need-approval",
          approval: { kind: "web_fetch", url: request.url },
        };
      case "ls": {
        const canonical = await this.resolveExistingAbsoluteDirectory(request.path);
        return this.authorizeExternalReadPath(
          canonical,
          "ls",
          bypassHighRiskApproval || this.requestMetadataFor(request)?.userInitiated === true,
        );
      }
      case "read_file": {
        const target = await this.resolveReadFileTarget(request.path);
        if (target.managed) {
          return { kind: "allowed" };
        }
        const canonical = target.canonicalPath;
        return this.authorizeExternalReadPath(
          canonical,
          "read_file",
          bypassHighRiskApproval || this.requestMetadataFor(request)?.userInitiated === true,
        );
      }
      case "create_file": {
        return this.authorizeWriteTool(request.path, bypassHighRiskApproval, () =>
          this.describeCreateFileApproval(request),
        );
      }
      case "create_plan": {
        return {
          kind: "need-approval",
          approval: await this.describeCreatePlanApproval(request),
        };
      }
      case CREATE_AUTOMATION_TOOL_NAME:
        return {
          kind: "need-approval",
          approval: await this.describeCreateAutomationApproval(request),
        };
      case "edit_file": {
        return this.authorizeWriteTool(request.path, bypassHighRiskApproval, () =>
          this.describeEditFileApproval(request),
        );
      }
      case "delete_file": {
        return this.authorizeWriteTool(request.path, bypassHighRiskApproval, () =>
          this.describeDeleteFileApproval(request),
        );
      }
      case APPLY_PATCH_HOST_TOOL_NAME: {
        return this.authorizeWriteTool(request.operation.path, bypassHighRiskApproval, () =>
          this.describeApplyPatchApproval(request),
        );
      }
      case "dream_list":
      case "dream_read":
      case "dream_record":
      case "dream_update":
      case "dream_delete":
      case "todo_list":
      case "todo_write":
        return { kind: "allowed" };
    }
  }

  /**
   * Structured approval descriptor for a call the host would auto-allow, used to enrich
   * hook-gated approvals with the same rich form (ToolExecutor.describeApproval). Best-effort:
   * unresolvable paths or unknown tools return undefined and the hook message stands alone.
   */
  async describeApproval(
    request: HostToolRequest<QuestionSpec>,
  ): Promise<ToolApprovalRequest | undefined> {
    try {
      switch (request.name) {
        case "shell":
          return this.describeShellApproval(request);
        case "web_fetch":
          return { kind: "web_fetch", url: request.url };
        case "ls": {
          const canonical = await this.resolveExistingAbsoluteDirectory(request.path);
          return this.buildReadPathApprovalDescriptor(canonical, "ls");
        }
        case "read_file": {
          const target = await this.resolveReadFileTarget(request.path);
          return this.buildReadPathApprovalDescriptor(target.canonicalPath, "read_file");
        }
        case "create_file":
          return this.describeCreateFileApproval(request);
        case "create_plan":
          return this.describeCreatePlanApproval(request);
        case "edit_file":
          return this.describeEditFileApproval(request);
        case "delete_file":
          return this.describeDeleteFileApproval(request);
        case APPLY_PATCH_HOST_TOOL_NAME:
          return this.describeApplyPatchApproval(request);
        case CREATE_AUTOMATION_TOOL_NAME:
          return await this.describeCreateAutomationApproval(request);
        default:
          return undefined;
      }
    } catch {
      return undefined;
    }
  }

  private describeShellApproval(
    request: Extract<HostToolRequest<QuestionSpec>, { name: "shell" }>,
  ): ToolApprovalRequest {
    const shell = this.toolDefinitionEnvironment();
    return {
      kind: "shell",
      command: request.command,
      reason: request.reason,
      terminal: shell.shellDisplayName,
    };
  }

  private async describeCreateFileApproval(
    request: Extract<HostToolRequest<QuestionSpec>, { name: "create_file" }>,
  ): Promise<ToolApprovalRequest> {
    const fileDiffPreview = await this.approvalFileDiffPreview({
      kind: "create_file",
      path: request.path,
      content: request.content,
    });
    return {
      kind: "create_file",
      path: request.path,
      contentChars: [...request.content].length,
      ...(fileDiffPreview ? { fileDiffPreview } : {}),
    };
  }

  private async describeCreatePlanApproval(
    request: Extract<HostToolRequest<QuestionSpec>, { name: "create_plan" }>,
  ): Promise<ToolApprovalRequest> {
    const fileDiffPreview = await this.approvalFileDiffPreview({
      kind: "create_plan",
      planName: request.plan_name,
      content: request.content,
    });
    return {
      kind: "create_plan",
      planName: request.plan_name,
      contentChars: [...request.content].length,
      ...(fileDiffPreview ? { fileDiffPreview } : {}),
    };
  }

  private async describeCreateAutomationApproval(
    request: Extract<HostToolRequest<QuestionSpec>, { name: typeof CREATE_AUTOMATION_TOOL_NAME }>,
  ): Promise<ToolApprovalRequest> {
    const trigger = await this.resolveAutomationTrigger(request.trigger);
    return {
      kind: "create_automation",
      title: request.title,
      trigger: trigger as JsonValue,
      approvalLevel: request.approval_level,
      overview: request.overview,
      overviewChars: [...request.overview].length,
    };
  }

  private async describeEditFileApproval(
    request: Extract<HostToolRequest<QuestionSpec>, { name: "edit_file" }>,
  ): Promise<ToolApprovalRequest> {
    const fileDiffPreview = await this.approvalFileDiffPreview({
      kind: "edit_file",
      path: request.path,
      oldText: request.old_text,
      newText: request.new_text,
    });
    return {
      kind: "edit_file",
      path: request.path,
      oldChars: [...request.old_text].length,
      newChars: [...request.new_text].length,
      ...(fileDiffPreview ? { fileDiffPreview } : {}),
    };
  }

  private async describeDeleteFileApproval(
    request: Extract<HostToolRequest<QuestionSpec>, { name: "delete_file" }>,
  ): Promise<ToolApprovalRequest> {
    const fileDiffPreview = await this.approvalFileDiffPreview({
      kind: "delete_file",
      path: request.path,
    });
    return {
      kind: "delete_file",
      path: request.path,
      ...(fileDiffPreview ? { fileDiffPreview } : {}),
    };
  }

  private async describeApplyPatchApproval(
    request: Extract<HostToolRequest<QuestionSpec>, { name: typeof APPLY_PATCH_HOST_TOOL_NAME }>,
  ): Promise<ToolApprovalRequest> {
    const diffLines =
      request.operation.diff === undefined ? 0 : request.operation.diff.split(/\r?\n/).length;
    const fileDiffPreview = await this.approvalFileDiffPreview({
      kind: "apply_patch",
      operation: request.operation,
    });
    return {
      kind: "apply_patch",
      operation: request.operation.type,
      path: request.operation.path,
      ...(request.operation.type === "update_file" ? { diffLines } : {}),
      ...(fileDiffPreview ? { fileDiffPreview } : {}),
    };
  }

  /**
   * Comparison roots for read approvals: the descriptor path is realpath'd, so the workspace
   * root must be too (macOS /var -> /private/var and similar symlinked roots never match
   * otherwise). A missing root falls back to the unresolved path — display concerns must not
   * kill the descriptor.
   */
  private readPathWorkspaceRoots(): string[] {
    const roots = [path.resolve(this.workspaceRoot)];
    try {
      const resolvedRoot = realpathSync(this.workspaceRoot);
      if (resolvedRoot !== roots[0]) {
        roots.push(resolvedRoot);
      }
    } catch {
      // Keep the unresolved root.
    }
    return roots;
  }

  private async buildReadPathApprovalDescriptor(
    canonical: string,
    operation: "read_file" | "ls",
  ): Promise<ToolApprovalRequest> {
    // Best-effort like the diff previews: an unreadable/binary/over-sized target just drops the
    // content preview, and the approval form falls back to the plain path text.
    let fileContentPreview;
    try {
      fileContentPreview = await buildApprovalFileContentPreview(canonical, operation);
    } catch {
      fileContentPreview = undefined;
    }
    // Display path: workspace-relative when inside the workspace, else the global absolute path.
    const withinRoot = this.readPathWorkspaceRoots().find((root) => isWithinRoot(canonical, root));
    let displayPath = canonical;
    if (withinRoot !== undefined) {
      const relative = path.relative(withinRoot, canonical).replace(/\\/g, "/");
      if (relative) {
        displayPath = relative;
      }
    }
    return {
      kind: "read_path",
      operation,
      path: displayPath,
      workspaceExternal: withinRoot === undefined,
      ...(fileContentPreview
        ? { fileContentPreview: { path: displayPath, content: fileContentPreview.content } }
        : {}),
    };
  }

  /**
   * Best-effort diff preview for the approval form: the target may vanish or the patch may not
   * apply between the tool call and the approval decision, so preview failures degrade to the
   * plain text prompt instead of failing the authorization.
   */
  private async approvalFileDiffPreview(
    source: ApprovalFileDiffPreviewSource,
  ): Promise<ToolApprovalFileDiffPreview | undefined> {
    try {
      return await buildApprovalFileDiffPreview(source, (inputPath) =>
        this.resolveWorkspaceWriteTarget(inputPath),
      );
    } catch {
      return undefined;
    }
  }

  async rememberApproval(
    target: PermissionMemoryTarget,
    scope: "session" | "config",
  ): Promise<void> {
    if (scope === "session") {
      this.sessionApprovals.add(sessionApprovalKey(target));
      return;
    }
    // Config scope persists the exact value as an allow rule; no wildcard inference.
    await savePermissionRule(
      this.spiritDataDir,
      target.kind,
      target.kind === "shell" ? target.command : target.path,
      "allow",
    );
  }

  async execute(request: HostToolRequest<QuestionSpec>): Promise<HostToolExecutionOutput | string> {
    switch (request.name) {
      case "finish_task":
        return createHostToolTextOutput(request.summary?.trim() || "Task marked complete.");
      case "delay":
      case "stop_task":
        throw new Error(`${request.name} requires the session task runtime.`);
      case "shell": {
        const shellMetadata = this.requestMetadataFor(request);
        return this.executeShell(request.command, {
          ...(shellMetadata?.onOutputChunk ? { onOutputChunk: shellMetadata.onOutputChunk } : {}),
          ...(shellMetadata?.toolCallId ? { toolCallId: shellMetadata.toolCallId } : {}),
          ...(shellMetadata?.signal ? { signal: shellMetadata.signal } : {}),
        });
      }
      case "web_fetch":
        return this.executeWebFetch(request.url);
      case "ls":
        return this.executeLs(request.path);
      case "glob":
        return this.executeGlob(request.pattern);
      case "read_file":
        return this.executeReadFile(request.path, request.offset, request.limit);
      case "grep":
        return this.executeSearchFiles(request.pattern, {
          ...(request.caseInsensitive !== undefined
            ? { caseInsensitive: request.caseInsensitive }
            : {}),
          ...(request.glob !== undefined ? { glob: request.glob } : {}),
          ...(request.outputMode !== undefined ? { outputMode: request.outputMode } : {}),
          ...(request.headLimit !== undefined ? { headLimit: request.headLimit } : {}),
          ...(request.offset !== undefined ? { offset: request.offset } : {}),
          ...(request.lineNumbers !== undefined ? { lineNumbers: request.lineNumbers } : {}),
          ...(request.afterContext !== undefined ? { afterContext: request.afterContext } : {}),
          ...(request.beforeContext !== undefined ? { beforeContext: request.beforeContext } : {}),
          ...(request.contextLines !== undefined ? { contextLines: request.contextLines } : {}),
          ...(request.fileType !== undefined ? { fileType: request.fileType } : {}),
          ...(request.includeIgnored !== undefined
            ? { includeIgnored: request.includeIgnored }
            : {}),
          ...(request.multiline !== undefined ? { multiline: request.multiline } : {}),
        });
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
        return this.executeCreateFile(request);
      case "create_plan":
        return this.executeCreatePlan(request);
      case CREATE_AUTOMATION_TOOL_NAME:
        return this.executeCreateAutomation(request);
      case "edit_file":
        return this.executeEditFile(request);
      case "delete_file":
        return this.executeDeleteFile(request);
      case APPLY_PATCH_HOST_TOOL_NAME:
        return this.executeApplyPatch(request);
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
    const imageType = detectGeneratedImageType(request.mediaType, request.data);
    const outputDir = path.join(this.spiritDataDir, GENERATED_IMAGES_DIR);
    await mkdir(outputDir, { recursive: true });

    const filePath = path.join(outputDir, `${Date.now()}-${randomUUID()}${imageType.extension}`);
    await writeFile(filePath, request.data);
    return {
      path: filePath,
      mimeType: imageType.mimeType,
      markdownRef: generatedImageMarkdownRef(filePath),
    };
  }

  async saveGeneratedVideo(
    request: HostGeneratedVideoSaveRequest,
  ): Promise<HostGeneratedVideoFile> {
    const videoType = detectGeneratedVideoType(request.mediaType, request.data);
    const outputDir = path.join(this.spiritDataDir, GENERATED_VIDEOS_DIR);
    await mkdir(outputDir, { recursive: true });

    const filePath = path.join(outputDir, `${Date.now()}-${randomUUID()}${videoType.extension}`);
    await writeFile(filePath, request.data);
    return {
      path: filePath,
      mimeType: videoType.mimeType,
      markdownRef: generatedVideoMarkdownRef(filePath),
    };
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
    for (const kill of this.activeShellKills.values()) {
      kill();
    }
    this.activeShellKills.clear();
  }

  abortShell(toolCallId: string): boolean {
    const trimmed = toolCallId.trim();
    if (!trimmed) {
      return false;
    }
    const kill = this.activeShellKills.get(trimmed);
    if (!kill) {
      return false;
    }
    kill();
    this.activeShellKills.delete(trimmed);
    return true;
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

  private resolveAvailableToolDefinitions(): JsonValue {
    return this.availableToolDefinitions?.() ?? [];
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

  /**
   * Current permission rules from `config.json`. The loader caches by file
   * mtime, so calling it on every authorize is cheap; lint warnings are
   * logged once per actual load (a reload returns a new warnings array).
   */
  private loadPermissionRules(): PermissionConfig {
    const { config, warnings } = this.permissionConfigLoader();
    if (warnings.length > 0 && warnings !== this.lastLoggedPermissionWarnings) {
      this.lastLoggedPermissionWarnings = warnings;
      for (const warning of warnings) {
        console.warn(`[permission] ${warning}`);
      }
    }
    return config;
  }

  /**
   * Authorization for ls / read_file once the target is canonicalized.
   * Order: deny rules (absolute; bypass-approval, userInitiated and session
   * memory never override) -> session memory -> matched ask / allow rules ->
   * built-in location fallback when NO rule matched. `foldAskToAllow` folds
   * every ask (rule or fallback) to allow under bypass-approval / userInitiated.
   */
  private canonicalWorkspaceRoot(): string {
    try {
      return realpathSync(this.workspaceRoot);
    } catch {
      return path.resolve(this.workspaceRoot);
    }
  }

  private async authorizeExternalReadPath(
    canonical: string,
    operation: "read_file" | "ls",
    foldAskToAllow: boolean,
  ): Promise<HostAuthorizationDecision<QuestionSpec>> {
    if (this.restrictFilesystemToWorkspace) {
      const allowed =
        isWithinRoot(canonical, this.canonicalWorkspaceRoot()) ||
        isSpiritDataInternalReadPath(canonical, this.context.spiritDataDir);
      if (!allowed) {
        return {
          kind: "denied",
          reason: `reads outside the workspace root are denied for "${canonical}"`,
        };
      }
    }
    const evaluation = evaluateReadFilePermission(
      canonical,
      this.loadPermissionRules().read_file ?? {},
      { workspaceRoot: this.canonicalWorkspaceRoot() },
    );
    if (evaluation.verdict === "deny") {
      return {
        kind: "denied",
        reason: `path "${canonical}" matched deny rule "${evaluation.matched?.pattern ?? ""}" in permission.read_file`,
      };
    }
    if (this.sessionApprovals.has(sessionApprovalKey({ kind: "read_file", path: canonical }))) {
      return { kind: "allowed" };
    }
    if (evaluation.matched !== undefined) {
      if (evaluation.verdict === "ask" && !foldAskToAllow) {
        return this.needReadPathApproval(canonical, operation);
      }
      return { kind: "allowed" };
    }
    // No rule matched: built-in location fallback. Workspace-internal and
    // Spirit-managed reads did not prompt before permission rules existed, so
    // the fail-safe ask lands only on paths outside those locations.
    if (this.isAllowedReadLocation(canonical) || foldAskToAllow) {
      return { kind: "allowed" };
    }
    return this.needReadPathApproval(canonical, operation);
  }

  private createReadFileExclusionPredicate(options: {
    excludeExplicitAsk: boolean;
  }): ((relativePath: string) => boolean) | undefined {
    const rules = this.loadPermissionRules().read_file ?? {};
    const bypass = this.getApprovalLevel?.() === "bypass-approval";
    const hasRelevantRule = Object.values(rules).some(
      (action) => action === "deny" || (options.excludeExplicitAsk && !bypass && action === "ask"),
    );
    if (!hasRelevantRule && !this.restrictFilesystemToWorkspace) {
      return undefined;
    }

    const workspaceRoot = this.canonicalWorkspaceRoot();
    const cache = new Map<string, boolean>();
    return (relativePath: string): boolean => {
      const cached = cache.get(relativePath);
      if (cached !== undefined) {
        return cached;
      }

      const absolute = path.resolve(workspaceRoot, relativePath);
      let canonical = absolute;
      try {
        canonical = realpathSync(absolute);
      } catch {
        // Keep unresolved absolute path when the entry disappeared or is unreadable.
      }

      const isDisallowed = (candidate: string): boolean => {
        if (this.restrictFilesystemToWorkspace) {
          const allowed =
            isWithinRoot(canonical, workspaceRoot) ||
            isSpiritDataInternalReadPath(canonical, this.context.spiritDataDir);
          if (!allowed) {
            return true;
          }
        }
        const evaluation = evaluateReadFilePermission(candidate, rules, { workspaceRoot });
        if (evaluation.verdict === "deny") {
          return true;
        }
        return (
          options.excludeExplicitAsk &&
          !bypass &&
          evaluation.matched !== undefined &&
          evaluation.verdict === "ask" &&
          !this.sessionApprovals.has(sessionApprovalKey({ kind: "read_file", path: canonical }))
        );
      };

      const excluded =
        isDisallowed(canonical) || (canonical !== absolute && isDisallowed(absolute));
      cache.set(relativePath, excluded);
      return excluded;
    };
  }

  private async authorizeWriteTool(
    inputPath: string,
    bypassHighRiskApproval: boolean,
    describeApproval: () => Promise<ToolApprovalRequest>,
  ): Promise<HostAuthorizationDecision<QuestionSpec>> {
    if (this.restrictFilesystemToWorkspace) {
      const trimmed = inputPath.trim();
      if (!trimmed) {
        return {
          kind: "denied",
          reason: "writes outside the workspace root are denied for an empty path",
        };
      }
      const resolvedTarget = path.isAbsolute(trimmed)
        ? path.resolve(trimmed)
        : path.resolve(this.workspaceRoot, trimmed);
      const canonicalTarget = canonicalPathOrResolved(resolvedTarget);
      const canonicalWorkspace = canonicalPathOrResolved(this.workspaceRoot);
      const relative = path.relative(canonicalWorkspace, canonicalTarget);
      if (isRelativePathEscape(relative)) {
        return {
          kind: "denied",
          reason: `writes outside the workspace root are denied for "${inputPath}"`,
        };
      }
      try {
        const st = lstatSync(canonicalTarget);
        if (st.isFile() && st.nlink > 1) {
          return {
            kind: "denied",
            reason: `writes to hard-linked file "${inputPath}" (nlink=${st.nlink}) are denied under workspace isolation`,
          };
        }
      } catch {
        // Target does not exist yet; creating a new file inside workspaceRoot is allowed.
      }
    }
    const classification = this.classifySpiritDataWritePath(inputPath);
    if (classification === "session-storage") {
      return {
        kind: "denied",
        reason: "Session storage is read-only and managed by the host.",
      };
    }
    if (classification === "host-managed-immutable") {
      return {
        kind: "denied",
        reason: `path "${inputPath}" is a host-managed configuration or trust file and cannot be modified by file tools`,
      };
    }
    if (classification === "spirit-data" && bypassHighRiskApproval) {
      return {
        kind: "denied",
        reason: `writes to "${inputPath}" inside the ${product.name} data directory are denied under bypass-approval`,
      };
    }
    if (bypassHighRiskApproval) {
      return { kind: "allowed" };
    }
    return {
      kind: "need-approval",
      approval: await describeApproval(),
    };
  }

  private classifySpiritDataWritePath(
    inputPath: string,
  ): "outside" | "plans" | "session-storage" | "host-managed-immutable" | "spirit-data" {
    const trimmed = inputPath.trim();
    if (!trimmed) {
      return "outside";
    }
    const target = path.isAbsolute(trimmed)
      ? path.resolve(trimmed)
      : path.resolve(this.workspaceRoot, trimmed);
    return classifyCanonicalSpiritDataWritePath(
      canonicalWritePath(target),
      canonicalWritePath(this.spiritDataDir),
    );
  }

  private async needReadPathApproval(
    canonical: string,
    operation: "read_file" | "ls",
  ): Promise<HostAuthorizationDecision<QuestionSpec>> {
    return {
      kind: "need-approval",
      approval: await this.buildReadPathApprovalDescriptor(canonical, operation),
      rememberTarget: { kind: "read_file", path: canonical },
    };
  }

  /**
   * Built-in no-rule fallback for reads: locations that were always readable
   * without prompting (workspace, Spirit-managed user area, Spirit data
   * internal dirs). Only consulted when no read_file rule matches.
   */
  private isAllowedReadLocation(canonical: string): boolean {
    return (
      isWithinRoot(canonical, this.canonicalWorkspaceRoot()) ||
      isInsideSpiritManagedUserArea(canonical, this.context) ||
      isSpiritDataInternalReadPath(canonical, this.context.spiritDataDir)
    );
  }

  private async resolveExistingAbsoluteDirectory(input: string): Promise<string> {
    const trimmed = input.trim();
    if (!trimmed) {
      throw new Error("path must not be empty");
    }
    if (!path.isAbsolute(trimmed)) {
      throw new Error(`ls only accepts absolute paths: ${trimmed}`);
    }
    const canonical = await realpath(trimmed);
    const st = await lstat(canonical);
    if (!st.isDirectory()) {
      throw new Error(`Not a directory: ${canonical}`);
    }
    return canonical;
  }

  private async resolveExistingFilePath(input: string): Promise<string> {
    const trimmed = input.trim();
    if (!trimmed) {
      throw new Error("path must not be empty");
    }
    const raw = path.isAbsolute(trimmed) ? trimmed : path.resolve(this.workspaceRoot, trimmed);
    return realpath(raw);
  }

  /** Canonical absolute path `read_file` would read for `input`. */
  async resolveReadFilePath(input: string): Promise<string> {
    return (await this.resolveReadFileTarget(input)).canonicalPath;
  }

  private async resolveReadFileTarget(input: string): Promise<ResolvedReadFileTarget> {
    const trimmed = input.trim();
    if (!trimmed) {
      throw new Error("path must not be empty");
    }

    const managedCanonical = await this.tryResolveManagedGeneratedAssetPath(trimmed);
    if (managedCanonical) {
      return {
        canonicalPath: managedCanonical,
        displayPath: trimmed,
        managed: true,
      };
    }

    const canonicalPath = await this.resolveExistingFilePath(trimmed);
    return {
      canonicalPath,
      displayPath: canonicalPath,
      managed: false,
    };
  }

  private async tryResolveManagedGeneratedAssetPath(
    reference: string,
  ): Promise<string | undefined> {
    const parsed = parseManagedGeneratedAssetReference(reference);
    if (!parsed) {
      return undefined;
    }

    const { kind, basename, reference: trimmed } = parsed;
    const assetLabel = kind === "image" ? "image" : "video";

    const managedRoot = path.join(this.spiritDataDir, generatedDirForKind(kind));
    const candidatePath = path.join(managedRoot, basename);
    try {
      const managedRootStats = await lstat(managedRoot);
      if (!managedRootStats.isDirectory() || managedRootStats.isSymbolicLink()) {
        throw new Error(`Invalid ${product.name}-managed ${assetLabel} directory: ${trimmed}`);
      }

      const candidate = await lstat(candidatePath);
      if (candidate.isSymbolicLink()) {
        throw new Error(
          `${product.name}-managed ${assetLabel} reference must not be a symlink: ${trimmed}`,
        );
      }
      if (!candidate.isFile()) {
        throw new Error(`${product.name}-managed ${assetLabel} not found: ${trimmed}`);
      }

      const [canonicalSpiritRoot, canonicalRoot, canonical] = await Promise.all([
        realpath(this.spiritDataDir),
        realpath(managedRoot),
        realpath(candidatePath),
      ]);
      if (!pathHasPrefix(canonicalRoot, canonicalSpiritRoot)) {
        throw new Error(
          `${product.name}-managed ${assetLabel} directory escapes allowed root: ${trimmed}`,
        );
      }
      if (!pathHasPrefix(canonical, canonicalRoot)) {
        throw new Error(
          `${product.name}-managed ${assetLabel} reference escapes allowed root: ${trimmed}`,
        );
      }

      const st = await lstat(canonical);
      if (st.isSymbolicLink() || !st.isFile()) {
        throw new Error(`${product.name}-managed ${assetLabel} not found: ${trimmed}`);
      }

      return canonical;
    } catch (error) {
      if (error instanceof Error && error.message.includes(trimmed)) {
        throw error;
      }
      throw new Error(`${product.name}-managed ${assetLabel} not found: ${trimmed}`, {
        cause: error,
      });
    }
  }

  private resolveWorkspaceWriteTarget(input: string): string {
    const trimmed = input.trim();
    if (!trimmed) {
      throw new Error("path must not be empty");
    }
    // Writes are gated by authorize(); do not re-apply a workspace allowlist here.
    const target = path.isAbsolute(trimmed)
      ? path.resolve(trimmed)
      : path.resolve(this.workspaceRoot, trimmed);
    const classification = classifyCanonicalSpiritDataWritePath(
      canonicalWritePath(target),
      canonicalWritePath(this.spiritDataDir),
    );
    if (classification === "session-storage") {
      throw new Error("Session storage is read-only and managed by the host.");
    }
    if (classification === "host-managed-immutable") {
      throw new Error(
        "Host configuration and trust files are managed by the host and cannot be modified by file tools.",
      );
    }
    return target;
  }

  private async executeLs(inputPath: string): Promise<string> {
    const root = await this.resolveExistingAbsoluteDirectory(inputPath);
    const files: string[] = [];
    const directories: string[] = [];
    let skippedDirs = 0;
    let skippedSymlinks = 0;

    let entries;
    try {
      entries = await readdir(root, { withFileTypes: true });
    } catch (error) {
      throw new Error(`Failed to read directory: ${root}`, { cause: error });
    }

    for (const entry of entries) {
      let fileType;
      try {
        fileType = await lstat(path.join(root, entry.name));
      } catch {
        continue;
      }
      const entryPath = path.join(root, entry.name);
      if (fileType.isSymbolicLink()) {
        skippedSymlinks += 1;
      } else if (fileType.isDirectory()) {
        directories.push(entryPath);
      } else if (fileType.isFile()) {
        files.push(entryPath);
      }
    }

    directories.sort((left, right) => left.localeCompare(right));
    files.sort((left, right) => left.localeCompare(right));

    return JSON.stringify({
      path: root,
      directories,
      files,
      skippedDirs,
      skippedSymlinks,
    });
  }

  private async executeReadFile(
    inputPath: string,
    offset?: number,
    limit?: number,
  ): Promise<HostToolExecutionOutput> {
    const target = await this.resolveReadFileTarget(inputPath);
    const canonical = target.canonicalPath;
    const errorPath = target.managed ? target.displayPath : canonical;

    let st;
    let bytes;
    try {
      st = await lstat(canonical);
      if (!st.isFile()) {
        throw new Error(`Not a file: ${errorPath}`);
      }

      bytes = await readFile(canonical);
    } catch (error) {
      if (error instanceof Error && error.message.includes(errorPath)) {
        throw error;
      }
      throw new Error(`Failed to read file: ${errorPath}`, { cause: error });
    }

    const image = detectSupportedImageFile(canonical, bytes);
    if (image) {
      return this.createImageToolOutput(target.displayPath, canonical, image.mimeType);
    }

    if (hasSupportedImageExtension(canonical)) {
      throw new Error(`Image file validation failed: ${errorPath}`);
    }

    const video = detectSupportedVideoFile(canonical, bytes);
    if (video) {
      return this.createVideoToolOutput(target.displayPath, canonical, video.mimeType);
    }

    if (hasSupportedVideoExtension(canonical)) {
      throw new Error(`Video file validation failed: ${errorPath}`);
    }

    if (bytes.includes(0)) {
      throw new Error(`Reading binary files as text is not supported: ${errorPath}`);
    }

    const content = bytes.toString("utf8");
    const start = offset ?? 1;
    if (start === 0) {
      throw new Error("offset is 1-based");
    }

    if (limit !== undefined && limit < 1) {
      throw new Error("limit must be >= 1");
    }

    const lines = content.split(/\r?\n/u);
    const totalLines = lines.length;
    const maxLine = Math.max(totalLines, 1);
    const s = Math.min(start, maxLine);
    const requestedEnd = limit !== undefined ? Math.min(s + limit - 1, maxLine) : maxLine;

    const keptLines: string[] = [];
    let usedBytes = 0;
    let byteCapped = false;
    let e = s;

    for (let lineNum = s; lineNum <= requestedEnd; lineNum += 1) {
      const line = lines[lineNum - 1] ?? "";
      const separatorBytes = keptLines.length > 0 ? 1 : 0;
      const lineBytes = Buffer.byteLength(line, "utf8");
      if (usedBytes + separatorBytes + lineBytes > MAX_READ_FILE_BYTES_DEFAULT) {
        if (keptLines.length === 0) {
          // Single line exceeds the safety cap: return a UTF-8-safe prefix of that line.
          keptLines.push(decodeUtf8(sliceUtf8Head(encodeUtf8(line), MAX_READ_FILE_BYTES_DEFAULT)));
          e = lineNum;
        }
        byteCapped = true;
        break;
      }
      keptLines.push(line);
      usedBytes += separatorBytes + lineBytes;
      e = lineNum;
    }

    const slicedContent = keptLines.join("\n");

    return createHostToolTextOutput(
      JSON.stringify({
        kind: "text",
        path: target.displayPath,
        startLine: s,
        endLine: e,
        totalLines,
        truncated: e < totalLines || byteCapped,
        content: slicedContent,
      }),
    );
  }

  private async executeGlob(inputPattern: string): Promise<string> {
    const pattern = normalizeWorkspaceGlobPattern(inputPattern);
    const rawMatches = (
      await globPaths(pattern, {
        cwd: this.workspaceRoot,
        absolute: false,
        nodir: true,
        dot: true,
        windowsPathsNoEscape: true,
        ignore: [...SEARCH_IGNORE_DIR_NAMES].map((name) => `**/${name}/**`),
      })
    )
      .map((value) => value.replace(/\\/gu, "/"))
      .sort((left, right) => left.localeCompare(right));
    const nonIgnoredMatches = await filterWorkspaceFilePathsByIgnore(
      this.workspaceRoot,
      rawMatches,
    );
    const isExcluded = this.createReadFileExclusionPredicate({ excludeExplicitAsk: false });
    const matches = isExcluded
      ? nonIgnoredMatches.filter((relativePath) => !isExcluded(relativePath))
      : nonIgnoredMatches;

    return JSON.stringify({
      pattern,
      matches,
      count: matches.length,
    });
  }

  private async executeSearchFiles(
    pattern: string,
    options: {
      caseInsensitive?: boolean;
      glob?: string;
      outputMode?: GrepToolOutputMode;
      headLimit?: number;
      offset?: number;
      lineNumbers?: boolean;
      afterContext?: number;
      beforeContext?: number;
      contextLines?: number;
      fileType?: string;
      includeIgnored?: boolean;
      multiline?: boolean;
    } = {},
  ): Promise<string> {
    const needle = pattern.trim();
    if (!needle) {
      throw new Error("search pattern must not be empty");
    }

    const globPattern =
      options.glob !== undefined && options.glob.trim() !== ""
        ? normalizeWorkspaceGlobPattern(options.glob)
        : null;
    const isPathExcluded = this.createReadFileExclusionPredicate({ excludeExplicitAsk: true });

    const { matches, truncated } = await runRipgrepSearch({
      workspaceRoot: this.workspaceRoot,
      query: needle,
      isRegexp: true,
      caseSensitive: options.caseInsensitive !== true,
      globPattern,
      maxMatches: GREP_TOOL_MAX_MATCHES,
      ...(options.contextLines !== undefined ? { context: options.contextLines } : {}),
      ...(options.beforeContext !== undefined ? { beforeContext: options.beforeContext } : {}),
      ...(options.afterContext !== undefined ? { afterContext: options.afterContext } : {}),
      ...(options.fileType ? { fileType: options.fileType } : {}),
      ...(options.includeIgnored !== undefined ? { includeIgnored: options.includeIgnored } : {}),
      ...(options.multiline !== undefined ? { multiline: options.multiline } : {}),
      ...(isPathExcluded ? { isPathExcluded } : {}),
    });

    const hasContext =
      (options.contextLines ?? 0) > 0 ||
      (options.beforeContext ?? 0) > 0 ||
      (options.afterContext ?? 0) > 0;

    return formatGrepToolOutput(matches, {
      ...(options.outputMode !== undefined ? { mode: options.outputMode } : {}),
      ...(options.lineNumbers !== undefined ? { lineNumbers: options.lineNumbers } : {}),
      ...(options.offset !== undefined ? { offset: options.offset } : {}),
      ...(options.headLimit !== undefined ? { headLimit: options.headLimit } : {}),
      blockSeparators: hasContext,
      truncated,
    });
  }

  private async executeShell(
    command: string,
    options: {
      onOutputChunk?: (chunk: string) => void | Promise<void>;
      toolCallId?: string;
      signal?: AbortSignal;
    } = {},
  ): Promise<HostToolExecutionOutput> {
    const shell = this.toolDefinitionEnvironment();
    const handle = runShell({
      workspaceRoot: this.workspaceRoot,
      command,
      ...(options.onOutputChunk ? { onOutputChunk: options.onOutputChunk } : {}),
      ...(options.signal ? { signal: options.signal } : {}),
    });
    const toolCallId = options.toolCallId?.trim();
    if (toolCallId) {
      this.activeShellKills.set(toolCallId, handle.kill);
    }
    let result;
    try {
      result = await handle.result;
    } finally {
      if (toolCallId) {
        this.activeShellKills.delete(toolCallId);
      }
    }

    const summaryText = serializeShellToolResult({
      ...buildShellToolResult({
        terminal: shell.shellDisplayName,
        workspace: this.workspaceRoot,
        command,
        exitCode: result.exitCode,
        stdout: result.stdout,
        stderr: result.stderr,
      }),
      ...(result.truncated ? { truncated: true } : {}),
    });
    return {
      ...createHostToolTextOutput(summaryText),
      execution: {
        failed: result.exitCode !== 0,
        ...(result.exitCode !== null ? { exitCode: result.exitCode } : {}),
      },
    };
  }

  private createImageToolOutput(
    displayPath: string,
    imagePath: string,
    mimeType: string,
    extraFields: Record<string, unknown> = {},
  ): HostToolExecutionOutput {
    const compatibilityProfile = this.getModelCompatibilityProfile?.();
    if (isImageInputBlocked(compatibilityProfile)) {
      return createHostToolTextOutput(
        JSON.stringify({
          kind: "image",
          ...extraFields,
          path: displayPath,
          mimeType,
          attached: false,
          note: "This model does not support image input; the image file cannot be returned as image input.",
        }),
      );
    }

    return createHostToolOutput(
      JSON.stringify({
        kind: "image",
        ...extraFields,
        path: displayPath,
        mimeType,
        attached: true,
        note: "Image file returned as image input.",
      }),
      [{ type: "image", path: imagePath }],
    );
  }

  private createVideoToolOutput(
    displayPath: string,
    videoPath: string,
    mimeType: string,
    extraFields: Record<string, unknown> = {},
  ): HostToolExecutionOutput {
    const compatibilityProfile = this.getModelCompatibilityProfile?.();
    if (isVideoInputBlocked(compatibilityProfile)) {
      return createHostToolTextOutput(
        JSON.stringify({
          kind: "video",
          ...extraFields,
          path: displayPath,
          mimeType,
          attached: false,
          note: "This model does not support video input; the video file cannot be returned as video input.",
        }),
      );
    }

    return createHostToolOutput(
      JSON.stringify({
        kind: "video",
        ...extraFields,
        path: displayPath,
        mimeType,
        attached: true,
        note: "Video file returned as video input.",
      }),
      [{ type: "video", path: videoPath }],
    );
  }

  private async persistWebFetchedImage(bytes: Uint8Array, extension: string): Promise<string> {
    const cacheDir = path.join(this.spiritDataDir, WEB_FETCH_IMAGE_CACHE_DIR);
    await mkdir(cacheDir, { recursive: true });

    const filePath = path.join(cacheDir, `${Date.now()}-${randomUUID()}${extension}`);
    await writeFile(filePath, bytes);
    await this.prunePersistedWebFetchedImages(cacheDir);
    return filePath;
  }

  private async prunePersistedWebFetchedImages(cacheDir: string): Promise<void> {
    try {
      const entries = await readdir(cacheDir);
      const now = Date.now();
      const retained: Array<{ path: string; mtimeMs: number }> = [];

      for (const entry of entries) {
        const filePath = path.join(cacheDir, entry);
        try {
          const metadata = await lstat(filePath);
          if (!metadata.isFile()) {
            continue;
          }

          if (now - metadata.mtimeMs > WEB_FETCH_IMAGE_RETENTION_MS) {
            await unlink(filePath);
            continue;
          }

          retained.push({ path: filePath, mtimeMs: metadata.mtimeMs });
        } catch {
          // Cleanup failure must not affect this tool result.
        }
      }

      retained.sort((left, right) => right.mtimeMs - left.mtimeMs);
      for (const stale of retained.slice(WEB_FETCH_IMAGE_CACHE_MAX_FILES)) {
        try {
          await unlink(stale.path);
        } catch {
          // Cleanup failure must not affect this tool result.
        }
      }
    } catch {
      // Cleanup failure must not affect this tool result.
    }
  }

  private async executeWebFetch(url: string): Promise<HostToolExecutionOutput> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), WEB_FETCH_TIMEOUT_MS);
    try {
      const { response, initialUrl, finalUrl } = await fetchValidatedWebResponse(url, {
        signal: controller.signal,
        headers: {
          "User-Agent": WEB_FETCH_USER_AGENT,
          Accept: WEB_FETCH_ACCEPT_HEADER,
          "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
        },
        ...(this.webFetchLookup !== undefined ? { lookup: this.webFetchLookup } : {}),
        ...(this.webFetchImpl !== undefined ? { fetchImpl: this.webFetchImpl } : {}),
      });
      const status = response.status;
      const contentType = response.headers.get("content-type") ?? "unknown";
      const imageExtension = inferSupportedImageExtensionFromWebResponse(finalUrl, contentType);
      const normalizedMimeType = normalizeMimeType(contentType);

      if (imageExtension || normalizedMimeType.startsWith("image/")) {
        if (!imageExtension) {
          void response.body?.cancel().catch(() => {});
          throw new Error(`Unsupported image response from web fetch: ${contentType}`);
        }

        const imageBytes = await readResponseBodyWithLimit(
          response,
          WEB_FETCH_MAX_IMAGE_BYTES,
          controller,
        );
        const bytes = Buffer.from(imageBytes.buffer, imageBytes.byteOffset, imageBytes.byteLength);
        const image = detectSupportedImageFile(`web-fetch${imageExtension}`, bytes);
        if (!image) {
          throw new Error(`Web image validation failed: ${finalUrl}`);
        }

        const cachedImagePath = await this.persistWebFetchedImage(bytes, imageExtension);
        return this.createImageToolOutput(cachedImagePath, cachedImagePath, image.mimeType, {
          url: initialUrl,
          finalUrl,
          status,
          contentType,
        });
      }

      const bodyBytes = await readResponseBodyWithLimit(
        response,
        WEB_FETCH_MAX_TEXT_BYTES,
        controller,
      );
      const raw = new TextDecoder().decode(bodyBytes);
      return createHostToolTextOutput(
        convertFetchedPageToToolText({
          url: initialUrl,
          finalUrl,
          status,
          contentType,
          raw,
        }),
      );
    } finally {
      clearTimeout(timeout);
    }
  }

  private assertCreateFileAllowed(resolvedPath: string): void {
    if (isPathUnderPlansDir(resolvedPath, this.context)) {
      throw new Error(
        "Use create_plan to create files under plans/; use edit_file to modify existing plan files.",
      );
    }
  }

  private async executeCreateFile(
    request: Extract<HostToolRequest<QuestionSpec>, { name: "create_file" }>,
  ): Promise<string> {
    const inputPath = request.path;
    const content = request.content;
    const target = this.resolveWorkspaceWriteTarget(inputPath);
    this.assertCreateFileAllowed(target);
    if (existsSync(target)) {
      throw new Error(`File already exists: ${target}`);
    }
    const before = await readHostFileSnapshot(target);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, content, "utf8");
    const after = await readHostFileSnapshot(target);
    await this.recordFileChange(request, target, before, after);
    return JSON.stringify({
      action: "create_file",
      path: target,
      chars: [...content].length,
    });
  }

  private async resolveAutomationTrigger(input: AutomationTriggerToolInput) {
    if (this.validateAutomationTrigger) {
      return this.validateAutomationTrigger(input);
    }
    const normalized = normalizeAutomationTrigger(input);
    if (!normalized) {
      throw new Error("Invalid automation trigger.");
    }
    return normalized;
  }

  private async executeCreateAutomation(
    request: Extract<HostToolRequest<QuestionSpec>, { name: typeof CREATE_AUTOMATION_TOOL_NAME }>,
  ): Promise<string> {
    const defaults = this.getAutomationCreateDefaults?.();
    if (!defaults) {
      throw new Error("create_automation is only available on the Desktop host.");
    }
    const store = createHostAutomationStore(this.spiritDataDir);
    const definition = await store.create({
      title: request.title,
      overview: request.overview,
      trigger: await this.resolveAutomationTrigger(request.trigger),
      workspaceRoot: defaults.workspaceRoot,
      modelRef: defaults.modelRef,
      ...(defaults.effort !== undefined ? { effort: defaults.effort } : {}),
      approvalLevel: request.approval_level,
      enabled: true,
    });
    this.onAutomationCreated?.(definition);
    return JSON.stringify({
      action: "create_automation",
      id: definition.id,
      title: definition.title,
      trigger: formatTriggerLabel(definition.trigger),
      workspace: definition.workspaceRoot,
    });
  }

  private async executeCreatePlan(
    request: Extract<HostToolRequest<QuestionSpec>, { name: "create_plan" }>,
  ): Promise<string> {
    const content = request.content;
    const target = resolvePlanFilePath(this.context, request.plan_name);
    if (existsSync(target)) {
      throw new Error(`Plan file already exists: ${target}`);
    }
    const before = await readHostFileSnapshot(target);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, content, "utf8");
    const after = await readHostFileSnapshot(target);
    await this.recordFileChange(request, target, before, after);
    return JSON.stringify({
      action: "create_plan",
      path: target,
      chars: [...content].length,
    });
  }

  private async executeEditFile(
    request: Extract<HostToolRequest<QuestionSpec>, { name: "edit_file" }>,
  ): Promise<string> {
    const inputPath = request.path;
    const oldText = request.old_text;
    const newText = request.new_text;
    if (!oldText.length) {
      throw new Error("edit_file old_text must not be empty");
    }
    const target = this.resolveWorkspaceWriteTarget(inputPath);
    if (!existsSync(target)) {
      throw new Error(`Path does not exist or is inaccessible: ${target}`);
    }
    const st = await lstat(target);
    if (!st.isFile()) {
      throw new Error(`Not a file: ${target}`);
    }

    const source = await readFile(target, "utf8");
    const before = await readHostFileSnapshot(target);
    const occurrences = countSubstringOccurrences(source, oldText);
    if (occurrences === 0) {
      const normalizedSource = normalizeLineEndings(source);
      const normalizedOld = normalizeLineEndings(oldText);
      const normalizedHits = countSubstringOccurrences(normalizedSource, normalizedOld);
      if (normalizedHits === 1) {
        const replaced = replaceSingleMatchAllowingNewlineDifferences(source, oldText, newText);
        if (replaced) {
          await writeFile(target, replaced.updated, "utf8");
          const after = await readHostFileSnapshot(target);
          await this.recordFileChange(request, target, before, after);
          return JSON.stringify({
            action: "edit_file",
            path: target,
            replacedOnce: true,
            matchMode: "normalized_newlines",
            oldChars: [...oldText].length,
            newChars: [...newText].length,
          });
        }
      }
      throw new Error("edit_file failed: old_text did not match the target file");
    }
    if (occurrences > 1) {
      throw new Error(
        `edit_file failed: old_text matched ${occurrences} times; provide a more specific snippet`,
      );
    }

    await writeFile(
      target,
      source.replace(oldText, () => newText),
      "utf8",
    );
    const after = await readHostFileSnapshot(target);
    await this.recordFileChange(request, target, before, after);
    return JSON.stringify({
      action: "edit_file",
      path: target,
      replacedOnce: true,
      oldChars: [...oldText].length,
      newChars: [...newText].length,
    });
  }

  private async executeApplyPatch(
    request: Extract<HostToolRequest<QuestionSpec>, { name: typeof APPLY_PATCH_HOST_TOOL_NAME }>,
  ): Promise<HostToolExecutionOutput> {
    const { operation } = request;
    switch (operation.type) {
      case "create_file": {
        if (operation.diff === undefined || operation.diff.trim().length === 0) {
          throw new Error("apply_patch create_file requires a non-empty diff");
        }
        const content = applyDiff("", operation.diff, "create");
        const summary = await this.executeCreateFile({
          name: "create_file",
          path: operation.path,
          content,
        });
        return hostOutputWithFileChangeDiff(summary, {
          path: operation.path,
          before: "",
          after: content,
        });
      }
      case "update_file": {
        if (operation.diff === undefined || operation.diff.trim().length === 0) {
          throw new Error("apply_patch update_file requires a non-empty diff");
        }
        const inputPath = operation.path;
        const target = this.resolveWorkspaceWriteTarget(inputPath);
        if (!existsSync(target)) {
          throw new Error(`Path does not exist or is inaccessible: ${target}`);
        }
        const st = await lstat(target);
        if (!st.isFile()) {
          throw new Error(`Not a file: ${target}`);
        }
        const source = await readFile(target, "utf8");
        const before = await readHostFileSnapshot(target);
        const updated = applyDiff(source, operation.diff);
        await writeFile(target, updated, "utf8");
        const after = await readHostFileSnapshot(target);
        await this.recordWritableFileChange(request, target, before, after, "edit_file", {
          name: "edit_file",
          path: operation.path,
          oldChars: [...source].length,
          newChars: [...updated].length,
        });
        return hostOutputWithFileChangeDiff(
          JSON.stringify({
            action: "apply_patch",
            operation: "update_file",
            path: target,
            oldChars: [...source].length,
            newChars: [...updated].length,
          }),
          { path: operation.path, before: source, after: updated },
        );
      }
      case "delete_file": {
        // Read the doomed content before unlink so the tool card can render a real delete diff.
        const target = this.resolveWorkspaceWriteTarget(operation.path);
        const doomed = await readFile(target, "utf8").catch(() => undefined);
        const summary = await this.executeDeleteFile({
          name: "delete_file",
          path: operation.path,
        });
        if (doomed === undefined) {
          return createHostToolTextOutput(summary);
        }
        return hostOutputWithFileChangeDiff(summary, {
          path: operation.path,
          before: doomed,
          after: "",
        });
      }
      default:
        throw new Error(
          `Unsupported apply_patch operation: ${(operation as ApplyPatchOperation).type}`,
        );
    }
  }

  private async executeDeleteFile(
    request: Extract<HostToolRequest<QuestionSpec>, { name: "delete_file" }>,
  ): Promise<string> {
    const inputPath = request.path;
    const target = this.resolveWorkspaceWriteTarget(inputPath);
    if (!existsSync(target)) {
      throw new Error(`Path does not exist or is inaccessible: ${target}`);
    }
    const st = await lstat(target);
    if (!st.isFile()) {
      throw new Error(`Not a file: ${target}`);
    }
    const before = await readHostFileSnapshot(target);
    await unlink(target);
    const after = await readHostFileSnapshot(target);
    await this.recordFileChange(request, target, before, after);
    return JSON.stringify({
      action: "delete_file",
      path: target,
    });
  }

  private async recordWritableFileChange(
    request: HostWritableFileToolRequest<QuestionSpec>,
    resolvedPath: string,
    before: HostRecordedFileChange["before"],
    after: HostRecordedFileChange["after"],
    kind: HostFileChangeKind,
    summary: HostFileChangeRequestSummary,
  ): Promise<void> {
    if (!this.fileChangeObserver) {
      return;
    }

    const metadata = this.requestMetadataFor(request);
    const change: HostRecordedFileChange = {
      kind,
      path: summary.path,
      resolvedPath,
      toolName: metadata?.toolName ?? request.name,
      ...(metadata?.toolCallId ? { toolCallId: metadata.toolCallId } : {}),
      ...(metadata?.subagentSessionId ? { subagentSessionId: metadata.subagentSessionId } : {}),
      ...(metadata?.subagentTitle ? { subagentTitle: metadata.subagentTitle } : {}),
      request: summary,
      before,
      after,
      createdAtUnixMs: Date.now(),
    };

    try {
      await this.fileChangeObserver.recordFileChange(change);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(
        `File change was written, but recording the rewind snapshot failed: ${message}`,
        { cause: error },
      );
    }
  }

  private async recordFileChange(
    request: HostFileToolRequest<QuestionSpec>,
    resolvedPath: string,
    before: HostRecordedFileChange["before"],
    after: HostRecordedFileChange["after"],
  ): Promise<void> {
    const changeKind: HostFileChangeKind =
      request.name === "create_plan" ? "create_file" : request.name;
    await this.recordWritableFileChange(
      request,
      resolvedPath,
      before,
      after,
      changeKind,
      summarizeFileToolRequest(request),
    );
  }

  private requestMetadataFor(
    request: HostToolRequest<QuestionSpec>,
  ): HostToolRequestMetadata | undefined {
    if (typeof request !== "object" || request === null) {
      return undefined;
    }
    return this.requestMetadata.get(request);
  }
}

function summarizeFileToolRequest<QuestionSpec>(
  request: HostFileToolRequest<QuestionSpec>,
): HostFileChangeRequestSummary {
  switch (request.name) {
    case "create_file":
      return {
        name: request.name,
        path: request.path,
        contentChars: [...request.content].length,
      };
    case "create_plan":
      return {
        name: "create_file",
        path: request.plan_name,
        contentChars: [...request.content].length,
      };
    case "edit_file":
      return {
        name: request.name,
        path: request.path,
        oldChars: [...request.old_text].length,
        newChars: [...request.new_text].length,
      };
    case "delete_file":
      return {
        name: request.name,
        path: request.path,
      };
  }
}

/** Session-memory key: exact shell command text or canonical read path, domain-prefixed. */
function sessionApprovalKey(target: PermissionMemoryTarget): string {
  return target.kind === "shell" ? `shell:${target.command}` : `read_file:${target.path}`;
}

function parseJsonObject(argumentsJson: string): HostJsonObject {
  if (argumentsJson.trim().length === 0) {
    return {};
  }
  const parsed = JSON.parse(argumentsJson) as HostJsonValue;
  if (!isJsonObject(parsed)) {
    throw new Error("Tool arguments must be an object.");
  }
  return parsed;
}

function parseTodoWriteItems(parsed: HostJsonObject): HostTodoItem[] {
  const rawItems = parsed.todos;
  if (!Array.isArray(rawItems)) {
    throw new Error("todos must be an array.");
  }
  return rawItems.map((entry, index) => {
    if (!isJsonObject(entry)) {
      throw new Error(`todos[${index}] must be an object.`);
    }
    const statusRaw = requiredString(entry, "status");
    if (statusRaw !== "pending" && statusRaw !== "in_progress" && statusRaw !== "completed") {
      throw new Error(`todos[${index}].status is invalid: ${statusRaw}`);
    }
    const idRaw = entry.id;
    const id = typeof idRaw === "string" && idRaw.trim().length > 0 ? idRaw.trim() : undefined;
    return {
      ...(id ? { id } : {}),
      title: requiredString(entry, "title"),
      status: statusRaw,
    };
  });
}

function parseApplyPatchOperation(parsed: HostJsonObject): ApplyPatchOperation {
  const operationRaw = parsed.operation;
  if (typeof operationRaw !== "object" || operationRaw === null || Array.isArray(operationRaw)) {
    throw new Error("apply_patch requires an operation object");
  }

  const operation = operationRaw as HostJsonObject;
  const type = requiredString(operation, "type");
  if (type !== "create_file" && type !== "update_file" && type !== "delete_file") {
    throw new Error(`apply_patch operation.type is invalid: ${type}`);
  }

  const path = requiredString(operation, "path");
  const diff = optionalStringStrict(operation, "diff");
  return {
    type,
    path,
    ...(diff !== undefined ? { diff } : {}),
  };
}

function requiredString(obj: HostJsonObject, key: string): string {
  const value = obj[key];
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error(`Field ${key} must be a non-empty string.`);
  }
  return value.trim();
}

function optionalString(obj: HostJsonObject, key: string): string | undefined {
  const value = obj[key];
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function optionalStringStrict(obj: HostJsonObject, key: string): string | undefined {
  if (!(key in obj) || obj[key] === null) {
    return undefined;
  }
  const value = obj[key];
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error(`${key} must be a non-empty string`);
  }
  return value.trim();
}

function optionalPositiveInt(obj: HostJsonObject, key: string): number | undefined {
  const value = obj[key];
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new Error(`Field ${key} must be an integer`);
  }
  const n = Math.trunc(value);
  if (n < 1) {
    throw new Error(`Field ${key} must be >= 1`);
  }
  return n;
}

function optionalBoolean(obj: HostJsonObject, key: string): boolean | undefined {
  const value = obj[key];
  return typeof value === "boolean" ? value : undefined;
}

function optionalNonNegativeInt(obj: HostJsonObject, key: string): number | undefined {
  const value = obj[key];
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new Error(`Field ${key} must be an integer`);
  }
  const n = Math.trunc(value);
  if (n < 0) {
    throw new Error(`Field ${key} must be >= 0`);
  }
  return n;
}

function optionalGrepOutputMode(obj: HostJsonObject, key: string): GrepToolOutputMode | undefined {
  const value = obj[key];
  if (value === undefined || value === null) {
    return undefined;
  }
  if (value === "content" || value === "files_with_matches" || value === "count_matches") {
    return value;
  }
  throw new Error(`Field ${key} must be one of: content, files_with_matches, count_matches`);
}

function normalizeWorkspaceGlobPattern(input: string): string {
  const trimmed = input.trim();
  if (!trimmed) {
    throw new Error("pattern must not be empty");
  }

  const normalized = trimmed.replace(/\\/gu, "/").replace(/^(?:\.\/)+/u, "");
  if (!normalized) {
    throw new Error("pattern must not be empty");
  }
  if (path.win32.isAbsolute(trimmed) || path.posix.isAbsolute(normalized)) {
    throw new Error(`glob only accepts workspace-relative patterns: ${trimmed}`);
  }
  if (normalized.split("/").some((segment) => segment === "..")) {
    throw new Error(`glob pattern must not escape the workspace: ${trimmed}`);
  }
  return normalized;
}

function isImageInputBlocked(profile: HostToolModelCompatibilityProfile | undefined): boolean {
  return profile?.hasExplicitCapabilities === true && profile.capabilities.imageInput !== true;
}

function isVideoInputBlocked(profile: HostToolModelCompatibilityProfile | undefined): boolean {
  return profile?.hasExplicitCapabilities === true && profile.capabilities.videoInput !== true;
}

function optionalStringArrayStrict(obj: HostJsonObject, key: string): string[] {
  if (!(key in obj) || obj[key] === null) {
    return [];
  }
  const value = obj[key];
  if (!Array.isArray(value)) {
    throw new Error(`${key} must be an array of strings`);
  }
  return value.map((item, index) => {
    if (typeof item !== "string" || item.trim().length === 0) {
      throw new Error(`${key}[${index}] must be a non-empty string`);
    }
    return item.trim();
  });
}

function optionalStringArrayPatch(obj: HostJsonObject, key: string): string[] | undefined {
  if (!(key in obj) || obj[key] === null) {
    return undefined;
  }
  return optionalStringArrayStrict(obj, key);
}

function parseAskQuestionsRequest(
  obj: HostJsonObject,
): HostToolRequest<HostAskQuestionsQuestionSpec> {
  const questionsValue = obj.questions;
  if (!Array.isArray(questionsValue) || questionsValue.length === 0) {
    throw new Error("ask_questions requires at least one question");
  }

  const questions = questionsValue.map((item, index) => parseQuestion(item, index));
  validateQuestions(questions);

  const title = optionalString(obj, "title");
  return {
    name: "ask_questions",
    ...(title ? { title } : {}),
    questions,
  };
}

function parseQuestion(value: HostJsonValue, index: number): HostAskQuestionsQuestionSpec {
  if (!isJsonObject(value)) {
    throw new Error(`questions[${index}] must be an object.`);
  }

  const optionsValue = value.options;
  const options = Array.isArray(optionsValue)
    ? optionsValue.map((option, optionIndex) => {
        if (!isJsonObject(option)) {
          throw new Error(`questions[${index}].options[${optionIndex}] must be an object.`);
        }
        const summary = optionalString(option, "summary");
        const parsedOption: HostAskQuestionsOptionSpec = {
          id: requiredString(option, "id"),
          label: requiredString(option, "label"),
        };
        if (summary) {
          parsedOption.summary = summary;
        }
        return parsedOption;
      })
    : [];

  return {
    id: requiredString(value, "id"),
    title: requiredString(value, "title"),
    allowMultiple: optionalBoolean(value, "allowMultiple") ?? false,
    options,
  };
}

function validateQuestions(questions: HostAskQuestionsQuestionSpec[]): void {
  const seenIds = new Set<string>();
  for (const question of questions) {
    const id = question.id.trim();
    if (!id) {
      throw new Error("ask_questions question id must not be empty");
    }
    if (seenIds.has(id)) {
      throw new Error(`ask_questions question id must be unique: ${id}`);
    }
    seenIds.add(id);
    if (!question.title.trim()) {
      throw new Error(`ask_questions question title must not be empty: ${id}`);
    }

    const seenOptionIds = new Set<string>();
    for (const option of question.options) {
      const optionId = option.id.trim();
      if (!optionId) {
        throw new Error(`ask_questions option id must not be empty: ${id}`);
      }
      if (seenOptionIds.has(optionId)) {
        throw new Error(`ask_questions option id must be unique: ${id}/${optionId}`);
      }
      seenOptionIds.add(optionId);
      if (!option.label.trim()) {
        throw new Error(`ask_questions option label must not be empty: ${id}`);
      }
    }
  }
}

function countSubstringOccurrences(haystack: string, needle: string): number {
  if (!needle.length) {
    return 0;
  }
  let count = 0;
  let pos = 0;
  while (pos <= haystack.length - needle.length) {
    const idx = haystack.indexOf(needle, pos);
    if (idx === -1) {
      break;
    }
    count += 1;
    pos = idx + needle.length;
  }
  return count;
}

function inferSupportedImageExtensionFromWebResponse(
  finalUrl: string,
  contentType: string,
): string | undefined {
  const mimeType = normalizeMimeType(contentType);
  switch (mimeType) {
    case "image/bmp":
      return ".bmp";
    case "image/gif":
      return ".gif";
    case "image/x-icon":
    case "image/vnd.microsoft.icon":
      return ".ico";
    case "image/jpeg":
      return ".jpg";
    case "image/png":
      return ".png";
    case "image/webp":
      return ".webp";
    default:
      break;
  }

  try {
    const extension = path.extname(new URL(finalUrl).pathname).toLowerCase();
    return hasSupportedImageExtension(`file${extension}`) ? extension : undefined;
  } catch {
    return undefined;
  }
}

function normalizeLineEndings(text: string): string {
  return text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
}

function lineEndingStyle(text: string): "none" | "crlf" | "lf" | "cr" | "mixed" {
  const hasCrlf = text.includes("\r\n");
  const normalized = text.replace(/\r\n/g, "");
  const hasLf = normalized.includes("\n");
  const hasCr = normalized.includes("\r");
  if (!hasCrlf && !hasLf && !hasCr) {
    return "none";
  }
  if (hasCrlf && !hasLf && !hasCr) {
    return "crlf";
  }
  if (!hasCrlf && hasLf && !hasCr) {
    return "lf";
  }
  if (!hasCrlf && !hasLf && hasCr) {
    return "cr";
  }
  return "mixed";
}

function rewriteLineEndings(text: string, targetStyle: "crlf" | "lf" | "cr"): string {
  const normalized = normalizeLineEndings(text);
  if (targetStyle === "crlf") {
    return normalized.replace(/\n/g, "\r\n");
  }
  if (targetStyle === "cr") {
    return normalized.replace(/\n/g, "\r");
  }
  return normalized;
}

function preferredLineEndingStyle(matchedSlice: string, source: string): "crlf" | "lf" | "cr" {
  const matchedStyle = lineEndingStyle(matchedSlice);
  if (matchedStyle === "crlf" || matchedStyle === "lf" || matchedStyle === "cr") {
    return matchedStyle;
  }
  const sourceStyle = lineEndingStyle(source);
  if (sourceStyle === "crlf" || sourceStyle === "cr") {
    return sourceStyle;
  }
  return "lf";
}

function normalizedByteOffsetsToSourceByteOffsets(source: string): number[] {
  const bytes = Buffer.from(source, "utf8");
  const mapping: number[] = [0];
  let index = 0;
  while (index < bytes.length) {
    if (bytes[index] === 0x0d && index + 1 < bytes.length && bytes[index + 1] === 0x0a) {
      mapping.push(index + 2);
      index += 2;
    } else if (bytes[index] === 0x0d) {
      mapping.push(index + 1);
      index += 1;
    } else {
      mapping.push(index + 1);
      index += 1;
    }
  }
  return mapping;
}

function replaceSingleMatchAllowingNewlineDifferences(
  source: string,
  oldText: string,
  newText: string,
): { updated: string } | undefined {
  const normalizedSource = normalizeLineEndings(source);
  const normalizedOld = normalizeLineEndings(oldText);
  const nBuf = Buffer.from(normalizedSource, "utf8");
  const oBuf = Buffer.from(normalizedOld, "utf8");
  const matches: number[] = [];
  if (!oBuf.length) {
    return undefined;
  }
  for (let index = 0; index <= nBuf.length - oBuf.length; index += 1) {
    if (nBuf.subarray(index, index + oBuf.length).equals(oBuf)) {
      matches.push(index);
    }
  }
  if (matches.length !== 1) {
    return undefined;
  }
  const normalizedStart = matches[0]!;
  const mapping = normalizedByteOffsetsToSourceByteOffsets(source);
  const normalizedEnd = normalizedStart + oBuf.length;
  const sourceStart = mapping[normalizedStart];
  const sourceEnd = mapping[normalizedEnd];
  if (sourceStart === undefined || sourceEnd === undefined) {
    return undefined;
  }
  const matchedBytes = Buffer.from(source, "utf8").subarray(sourceStart, sourceEnd);
  const matchedSlice = matchedBytes.toString("utf8");
  const replacement = rewriteLineEndings(newText, preferredLineEndingStyle(matchedSlice, source));
  const prefix = Buffer.from(source, "utf8").subarray(0, sourceStart).toString("utf8");
  const suffix = Buffer.from(source, "utf8").subarray(sourceEnd).toString("utf8");
  return { updated: `${prefix}${replacement}${suffix}` };
}

function detectGeneratedImageType(
  mediaType: string,
  bytes: Uint8Array,
): { extension: string; mimeType: string } {
  const normalizedMediaType = mediaType.toLowerCase().split(";", 1)[0]?.trim() ?? "";
  const preferredExtension = imageExtensionForMediaType(normalizedMediaType);
  if (preferredExtension && detectSupportedImageFile(`generated${preferredExtension}`, bytes)) {
    return {
      extension: preferredExtension,
      mimeType: mimeTypeForImageExtension(preferredExtension) ?? "image/png",
    };
  }

  for (const extension of [".png", ".jpg", ".webp", ".gif", ".bmp", ".ico"] as const) {
    const detected = detectSupportedImageFile(`generated${extension}`, bytes);
    if (detected) {
      return {
        extension: detected.extension,
        mimeType: detected.mimeType,
      };
    }
  }

  const fallbackExtension = preferredExtension ?? ".png";
  return {
    extension: fallbackExtension,
    mimeType: mimeTypeForImageExtension(fallbackExtension) ?? "image/png",
  };
}

function imageExtensionForMediaType(mediaType: string): string | undefined {
  switch (mediaType) {
    case "image/bmp":
      return ".bmp";
    case "image/gif":
      return ".gif";
    case "image/x-icon":
    case "image/vnd.microsoft.icon":
      return ".ico";
    case "image/jpeg":
      return ".jpg";
    case "image/png":
      return ".png";
    case "image/webp":
      return ".webp";
    default:
      return undefined;
  }
}

function mimeTypeForImageExtension(extension: string): string | undefined {
  switch (extension) {
    case ".bmp":
      return "image/bmp";
    case ".gif":
      return "image/gif";
    case ".ico":
      return "image/x-icon";
    case ".jpg":
      return "image/jpeg";
    case ".png":
      return "image/png";
    case ".webp":
      return "image/webp";
    default:
      return undefined;
  }
}

function detectGeneratedVideoType(
  mediaType: string,
  bytes: Uint8Array,
): { extension: string; mimeType: string } {
  const normalizedMediaType = mediaType.toLowerCase().split(";", 1)[0]?.trim() ?? "";
  const preferredExtension = videoExtensionForMediaType(normalizedMediaType);
  if (preferredExtension && detectSupportedVideoFile(`generated${preferredExtension}`, bytes)) {
    return {
      extension: preferredExtension,
      mimeType: mimeTypeForVideoExtension(preferredExtension) ?? "video/mp4",
    };
  }

  for (const extension of [".mp4", ".webm", ".mov", ".mpeg", ".mpg"] as const) {
    const detected = detectSupportedVideoFile(`generated${extension}`, bytes);
    if (detected) {
      return {
        extension: detected.extension,
        mimeType: detected.mimeType,
      };
    }
  }

  const fallbackExtension = preferredExtension ?? ".mp4";
  return {
    extension: fallbackExtension,
    mimeType: mimeTypeForVideoExtension(fallbackExtension) ?? "video/mp4",
  };
}

function videoExtensionForMediaType(mediaType: string): string | undefined {
  switch (mediaType) {
    case "video/mp4":
      return ".mp4";
    case "video/webm":
      return ".webm";
    case "video/quicktime":
      return ".mov";
    case "video/mpeg":
      return ".mpeg";
    default:
      return undefined;
  }
}

function mimeTypeForVideoExtension(extension: string): string | undefined {
  switch (extension) {
    case ".mp4":
      return "video/mp4";
    case ".webm":
      return "video/webm";
    case ".mov":
      return "video/quicktime";
    case ".mpeg":
    case ".mpg":
      return "video/mpeg";
    default:
      return undefined;
  }
}

function isJsonObject(value: HostJsonValue): value is HostJsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isRelativePathEscape(relative: string): boolean {
  return (
    relative === ".." ||
    relative.startsWith("../") ||
    relative.startsWith("..\\") ||
    path.isAbsolute(relative)
  );
}

function isWithinRoot(candidate: string, root: string): boolean {
  const relative = path.relative(root, candidate);
  return relative === "" || !isRelativePathEscape(relative);
}

function classifyCanonicalSpiritDataWritePath(
  canonicalTarget: string,
  canonicalDataRoot: string,
): "outside" | "plans" | "session-storage" | "host-managed-immutable" | "spirit-data" {
  const relative = path.relative(canonicalDataRoot, canonicalTarget);
  if (isRelativePathEscape(relative)) {
    return "outside";
  }
  const posixLower = relative.replaceAll("\\", "/").toLowerCase();
  if (/^(?:sessions\.db(?:-wal|-shm)?$|(?:sessions|blobs)(?:\/|$))/u.test(posixLower)) {
    return "session-storage";
  }
  if (/^(?:config\.json(?:\.lock)?$|workspace-capability-trust\.json$)/u.test(posixLower)) {
    return "host-managed-immutable";
  }
  if (/^plans(?:\/|$)/u.test(posixLower)) {
    return "plans";
  }
  return "spirit-data";
}

function canonicalWritePath(target: string, depth = 0): string {
  const MAX_SYMLINK_HOPS = 40;
  try {
    return realpathSync(target);
  } catch (error) {
    if (!(error instanceof Error) || !("code" in error) || error.code !== "ENOENT") throw error;
    // Follow dangling symlinks so links pointing to not-yet-created protected files still resolve
    // to their true destination.
    if (depth < MAX_SYMLINK_HOPS) {
      try {
        if (lstatSync(target).isSymbolicLink()) {
          const linkTarget = readlinkSync(target);
          return canonicalWritePath(path.resolve(path.dirname(target), linkTarget), depth + 1);
        }
      } catch {
        // Not a symlink; canonicalize the parent directory below.
      }
    }
    const parent = path.dirname(target);
    if (parent === target) throw error;
    return path.join(canonicalWritePath(parent, depth), path.basename(target));
  }
}

function canonicalPathOrResolved(inputPath: string): string {
  const resolved = path.resolve(inputPath);
  try {
    return canonicalWritePath(resolved);
  } catch {
    return resolved;
  }
}

function isSpiritDataInternalReadPath(resolvedPath: string, spiritDataDir: string): boolean {
  // Part of the built-in no-rule read fallback (see isAllowedReadLocation): a session's
  // transcripts, task output and tool output archives, and files downloaded while Spirit drives
  // a Desktop web view, stay readable without a rule.
  const root = canonicalPathOrResolved(spiritDataDir);
  return (
    pathHasPrefix(resolvedPath, sessionFilesRoot(root)) ||
    pathHasPrefix(resolvedPath, webViewDownloadsRoot(root))
  );
}

function isInsideSpiritManagedUserArea(
  resolvedPath: string,
  context: InstructionDiscoveryContext,
): boolean {
  // Built-in no-rule read fallback: user rules, plans and user skills.
  const paths = resolveInstructionPaths({
    workspaceRoot: context.workspaceRoot,
    spiritDataDir: context.spiritDataDir,
    userAgentsDir: context.userAgentsDir,
  });
  return [
    paths.userRuleFile,
    paths.userAgentsRuleFile,
    paths.plansDir,
    paths.userSkillsDir,
    paths.userAgentsSkillsDir,
  ]
    .map((allowed) => canonicalPathOrResolved(allowed))
    .some((allowed) => pathHasPrefix(resolvedPath, allowed));
}

function pathCompareKey(inputPath: string): string {
  let normalized = path.resolve(inputPath).replace(/\\/gu, "/");
  if (normalized.startsWith("//?/UNC/")) {
    normalized = `//${normalized.slice("//?/UNC/".length)}`;
  } else if (normalized.startsWith("//?/")) {
    normalized = normalized.slice("//?/".length);
  }
  return normalized.replace(/\/+$/u, "");
}

function pathHasPrefix(candidate: string, prefix: string): boolean {
  const c = pathCompareKey(candidate);
  const p = pathCompareKey(prefix);
  return c === p || c.startsWith(`${p}/`);
}

function tokenize(input: string): string[] {
  const tokens: string[] = [];
  let buffer = "";
  let inQuotes = false;

  for (const character of input) {
    if (character === '"') {
      inQuotes = !inQuotes;
      continue;
    }
    if (/\s/u.test(character) && !inQuotes) {
      if (buffer.length > 0) {
        tokens.push(buffer);
        buffer = "";
      }
      continue;
    }
    buffer += character;
  }

  if (buffer.length > 0) {
    tokens.push(buffer);
  }

  return tokens;
}

function parseOptionalManualLine(value: string | undefined, label: string): number | undefined {
  if (value === undefined) {
    return undefined;
  }
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed) || parsed < 0) {
    throw new Error(`${label} is invalid: ${value}`);
  }
  return parsed;
}
