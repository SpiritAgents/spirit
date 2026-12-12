import { lstatSync, realpathSync } from "node:fs";
import path from "node:path";

import {
  APPLY_PATCH_HOST_TOOL_NAME,
  type JsonValue,
  type PermissionMemoryTarget,
  type ToolApprovalFileDiffPreview,
  type ToolApprovalRequest,
} from "@spiritagent/agent-core";
import type {
  HostAskQuestionsQuestionSpec,
  HostAuthorizationDecision,
  HostToolRequest,
} from "@spiritagent/api/tools";
import { CREATE_AUTOMATION_TOOL_NAME } from "@spiritagent/automations/automation-host-tool";
import type { PermissionConfig } from "@spiritagent/config";
import { sessionFilesRoot, webViewDownloadsRoot } from "@spiritagent/config/data-paths";
import {
  createPermissionConfigLoader,
  evaluateReadFilePermission,
  evaluateShellPermission,
  savePermissionRule,
  type PermissionConfigLoadResult,
} from "@spiritagent/permissions";
import {
  buildApprovalFileContentPreview,
  buildApprovalFileDiffPreview,
  type ApprovalFileDiffPreviewSource,
} from "@spiritagent/permissions/approval-file-preview";
import { product } from "@spiritagent/product";
import {
  canonicalPathOrResolved,
  canonicalizePath,
  isInsideSpiritManagedUserArea,
  isRelativePathEscape,
  isWithinRoot,
} from "@spiritagent/workspace/path-containment";

import { resolveAutomationTrigger } from "./automation-tool.js";
import {
  classifyCanonicalSpiritDataWritePath,
  resolveExistingAbsoluteDirectory,
  resolveReadFileTarget,
  resolveWorkspaceWriteTarget,
  type SpiritDataWritePathKind,
} from "./fs-tools.js";
import { canonicalWorkspaceRoot, type ToolServiceContext } from "./tool-service-context.js";

/** Session-memory key: exact shell command text or canonical read path, domain-prefixed. */
export function sessionApprovalKey(target: PermissionMemoryTarget): string {
  return target.kind === "shell" ? `shell:${target.command}` : `read_file:${target.path}`;
}

export function isSpiritDataInternalReadPath(resolvedPath: string, spiritDataDir: string): boolean {
  // Part of the built-in no-rule read fallback (see isAllowedReadLocation): a session's
  // transcripts, task output and tool output archives, and files downloaded while Spirit drives
  // a Desktop web view, stay readable without a rule.
  const root = canonicalPathOrResolved(spiritDataDir);
  return (
    isWithinRoot(resolvedPath, sessionFilesRoot(root)) ||
    isWithinRoot(resolvedPath, webViewDownloadsRoot(root))
  );
}

export class ToolApprovalController<QuestionSpec = HostAskQuestionsQuestionSpec> {
  private readonly permissionConfigLoader: () => PermissionConfigLoadResult;
  private lastLoggedPermissionWarnings: string[] | undefined;
  /** Session-scoped remembered approvals; keys from {@link sessionApprovalKey}. */
  private readonly sessionApprovals = new Set<string>();

  constructor(private readonly ctx: ToolServiceContext) {
    this.permissionConfigLoader = createPermissionConfigLoader(ctx.spiritDataDir);
  }

  async authorize(
    request: HostToolRequest<QuestionSpec>,
  ): Promise<HostAuthorizationDecision<QuestionSpec>> {
    const bypassHighRiskApproval =
      this.ctx.getApprovalLevel?.() === "bypass-approval" && request.name !== "ask_questions";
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
        const metadata = this.ctx.requestMetadataFor(request);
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
        const canonical = await resolveExistingAbsoluteDirectory(request.path);
        return this.authorizeExternalReadPath(
          canonical,
          "ls",
          bypassHighRiskApproval || this.ctx.requestMetadataFor(request)?.userInitiated === true,
        );
      }
      case "read_file": {
        const target = await resolveReadFileTarget(this.ctx, request.path);
        if (target.managed) {
          return { kind: "allowed" };
        }
        const canonical = target.canonicalPath;
        return this.authorizeExternalReadPath(
          canonical,
          "read_file",
          bypassHighRiskApproval || this.ctx.requestMetadataFor(request)?.userInitiated === true,
        );
      }
      case "create_file":
        return this.authorizeWriteTool(request.path, bypassHighRiskApproval, () =>
          this.describeCreateFileApproval(request),
        );
      case "create_plan":
        return {
          kind: "need-approval",
          approval: await this.describeCreatePlanApproval(request),
        };
      case CREATE_AUTOMATION_TOOL_NAME:
        return {
          kind: "need-approval",
          approval: await this.describeCreateAutomationApproval(request),
        };
      case "edit_file":
        return this.authorizeWriteTool(request.path, bypassHighRiskApproval, () =>
          this.describeEditFileApproval(request),
        );
      case "delete_file":
        return this.authorizeWriteTool(request.path, bypassHighRiskApproval, () =>
          this.describeDeleteFileApproval(request),
        );
      case APPLY_PATCH_HOST_TOOL_NAME:
        return this.authorizeWriteTool(request.operation.path, bypassHighRiskApproval, () =>
          this.describeApplyPatchApproval(request),
        );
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
          const canonical = await resolveExistingAbsoluteDirectory(request.path);
          return this.buildReadPathApprovalDescriptor(canonical, "ls");
        }
        case "read_file": {
          const target = await resolveReadFileTarget(this.ctx, request.path);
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
      this.ctx.spiritDataDir,
      target.kind,
      target.kind === "shell" ? target.command : target.path,
      "allow",
    );
  }

  createReadFileExclusionPredicate(options: {
    excludeExplicitAsk: boolean;
  }): ((relativePath: string) => boolean) | undefined {
    const rules = this.loadPermissionRules().read_file ?? {};
    const bypass = this.ctx.getApprovalLevel?.() === "bypass-approval";
    const hasRelevantRule = Object.values(rules).some(
      (action) => action === "deny" || (options.excludeExplicitAsk && !bypass && action === "ask"),
    );
    if (!hasRelevantRule && !this.ctx.restrictFilesystemToWorkspace) {
      return undefined;
    }

    const workspaceRoot = canonicalWorkspaceRoot(this.ctx.workspaceRoot);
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
        if (this.ctx.restrictFilesystemToWorkspace) {
          const allowed =
            isWithinRoot(canonical, workspaceRoot) ||
            isSpiritDataInternalReadPath(canonical, this.ctx.context.spiritDataDir);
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

  private describeShellApproval(
    request: Extract<HostToolRequest<QuestionSpec>, { name: "shell" }>,
  ): ToolApprovalRequest {
    const shell = this.ctx.toolDefinitionEnvironment();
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
    const trigger = await resolveAutomationTrigger(this.ctx, request.trigger);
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
    const workspaceRoot = canonicalWorkspaceRoot(this.ctx.workspaceRoot);
    const isInsideWorkspace = isWithinRoot(canonical, workspaceRoot);
    let displayPath = canonical;
    if (isInsideWorkspace) {
      const relative = path.relative(workspaceRoot, canonical).replace(/\\/g, "/");
      if (relative && !isRelativePathEscape(relative)) {
        displayPath = relative;
      }
    }
    return {
      kind: "read_path",
      operation,
      path: displayPath,
      workspaceExternal: !isInsideWorkspace,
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
        resolveWorkspaceWriteTarget(this.ctx, inputPath),
      );
    } catch {
      return undefined;
    }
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
  private async authorizeExternalReadPath(
    canonical: string,
    operation: "read_file" | "ls",
    foldAskToAllow: boolean,
  ): Promise<HostAuthorizationDecision<QuestionSpec>> {
    const workspaceRoot = canonicalWorkspaceRoot(this.ctx.workspaceRoot);
    if (this.ctx.restrictFilesystemToWorkspace) {
      const allowed =
        isWithinRoot(canonical, workspaceRoot) ||
        isSpiritDataInternalReadPath(canonical, this.ctx.context.spiritDataDir);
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
      { workspaceRoot },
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

  private async authorizeWriteTool(
    inputPath: string,
    bypassHighRiskApproval: boolean,
    describeApproval: () => Promise<ToolApprovalRequest>,
  ): Promise<HostAuthorizationDecision<QuestionSpec>> {
    if (this.ctx.restrictFilesystemToWorkspace) {
      const trimmed = inputPath.trim();
      if (!trimmed) {
        return {
          kind: "denied",
          reason: "writes outside the workspace root are denied for an empty path",
        };
      }
      const resolvedTarget = path.isAbsolute(trimmed)
        ? path.resolve(trimmed)
        : path.resolve(this.ctx.workspaceRoot, trimmed);
      const canonicalTarget = canonicalPathOrResolved(resolvedTarget);
      if (!isWithinRoot(canonicalTarget, this.ctx.workspaceRoot)) {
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

  private classifySpiritDataWritePath(inputPath: string): SpiritDataWritePathKind {
    const trimmed = inputPath.trim();
    if (!trimmed) {
      return "outside";
    }
    const target = path.isAbsolute(trimmed)
      ? path.resolve(trimmed)
      : path.resolve(this.ctx.workspaceRoot, trimmed);
    return classifyCanonicalSpiritDataWritePath(
      canonicalizePath(target),
      canonicalizePath(this.ctx.spiritDataDir),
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
      isWithinRoot(canonical, canonicalWorkspaceRoot(this.ctx.workspaceRoot)) ||
      isInsideSpiritManagedUserArea(canonical, this.ctx.context) ||
      isSpiritDataInternalReadPath(canonical, this.ctx.context.spiritDataDir)
    );
  }
}
