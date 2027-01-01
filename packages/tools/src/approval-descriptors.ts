import { lstatSync, realpathSync } from "node:fs";
import path from "node:path";

import {
  APPLY_PATCH_HOST_TOOL_NAME,
  type PermissionMemoryTarget,
  type ToolApprovalFileDiffPreview,
  type ToolApprovalRequest,
} from "@spiritagent/agent-core";
import type {
  HostAskQuestionsQuestionSpec,
  HostAuthorizationDecision,
  HostToolRequest,
} from "@spiritagent/api/tools";
import type { PermissionConfig } from "@spiritagent/config";
import { sessionFilesRoot, webViewDownloadsRoot } from "@spiritagent/config/data-paths";
import {
  createPermissionConfigLoader,
  evaluateReadFilePermission,
  evaluateShellPermission,
  savePermissionRule,
  type PermissionConfigLoadResult,
} from "@spiritagent/permissions";
import { compileReadFileRules } from "@spiritagent/permissions/evaluate";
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

import {
  classifyCanonicalSpiritDataWritePath,
  resolveExistingAbsoluteDirectory,
  resolveReadFileTarget,
  resolveWorkspaceWriteTarget,
  type ResolvedReadFileTarget,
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

  private readonly readTargets = new WeakMap<object, ResolvedReadFileTarget>();

  readTargetFor(request: object) {
    return this.readTargets.get(request);
  }

  async authorizeReadFile(request: { path: string }, allowGeneratedMedia = false) {
    this.readTargets.delete(request);
    const target = await resolveReadFileTarget(this.ctx, request.path);
    const decision = await this.authorizeExternalReadPath(
      target.canonicalPath,
      "read_file",
      this.ctx.getApprovalLevel?.() === "bypass-approval" ||
        this.ctx.requestMetadataFor(request)?.userInitiated === true,
      // Only consumers that revalidate the opened file can claim this exemption.
      allowGeneratedMedia && target.generated,
    );
    if (decision.kind !== "denied") this.readTargets.set(request, target);
    return { canonicalPath: target.canonicalPath, decision };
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
      case "delay":
      case "stop_task":
      case "glob":
      case "grep":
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
      case "read_file":
        return (await this.authorizeReadFile(request, true)).decision;
      case "create_file":
        return this.authorizeWriteTool(request.path, bypassHighRiskApproval, () =>
          this.describeCreateFileApproval(request),
        );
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

  /** Unresolvable paths and unsupported tools leave the hook message as the only prompt. */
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
          const target =
            this.readTargetFor(request) ?? (await resolveReadFileTarget(this.ctx, request.path));
          return this.buildReadPathApprovalDescriptor(target.canonicalPath, "read_file");
        }
        case "create_file":
          return this.describeCreateFileApproval(request);
        case "edit_file":
          return this.describeEditFileApproval(request);
        case "delete_file":
          return this.describeDeleteFileApproval(request);
        case APPLY_PATCH_HOST_TOOL_NAME:
          return this.describeApplyPatchApproval(request);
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
    const excludeExplicitAsk = options.excludeExplicitAsk && !bypass;
    const hasRelevantRule = Object.values(rules).some(
      (action) => action === "deny" || (excludeExplicitAsk && action === "ask"),
    );
    if (!hasRelevantRule && !this.ctx.restrictFilesystemToWorkspace) {
      return undefined;
    }

    const workspaceRoot = canonicalWorkspaceRoot(this.ctx.workspaceRoot);
    const restrictToWorkspace = this.ctx.restrictFilesystemToWorkspace;
    const tryCanonicalizeRoot = (target: string): string | undefined => {
      try {
        return canonicalizePath(target);
      } catch {
        return undefined;
      }
    };
    // Pre-canonicalize constant roots once per predicate instead of re-running
    // realpathSync on every matched file. Fail closed (undefined) if canonicalization fails.
    const canonicalWorkspace = restrictToWorkspace ? tryCanonicalizeRoot(workspaceRoot) : undefined;
    const canonicalSpiritDataDir = restrictToWorkspace
      ? canonicalPathOrResolved(this.ctx.context.spiritDataDir)
      : undefined;
    const canonicalSessionFilesRoot = canonicalSpiritDataDir
      ? tryCanonicalizeRoot(sessionFilesRoot(canonicalSpiritDataDir))
      : undefined;
    const canonicalWebViewDownloadsRoot = canonicalSpiritDataDir
      ? tryCanonicalizeRoot(webViewDownloadsRoot(canonicalSpiritDataDir))
      : undefined;

    const compiledRules = hasRelevantRule ? compileReadFileRules(rules, workspaceRoot) : undefined;
    const cache = new Map<string, boolean>();
    const dirRealpathCache = new Map<string, string | null>([[workspaceRoot, workspaceRoot]]);

    const resolveCanonicalCandidate = (
      absolute: string,
    ): { canonical: string; realpathSucceeded: boolean; resolvedByRealpath: boolean } => {
      if (absolute === workspaceRoot) {
        return { canonical: workspaceRoot, realpathSucceeded: true, resolvedByRealpath: true };
      }
      const parentDir = path.dirname(absolute);
      let canonicalParent = dirRealpathCache.get(parentDir);
      if (canonicalParent === undefined) {
        try {
          canonicalParent = realpathSync(parentDir);
        } catch {
          canonicalParent = null;
        }
        dirRealpathCache.set(parentDir, canonicalParent);
      }
      if (canonicalParent !== null) {
        const leafPath = path.join(canonicalParent, path.basename(absolute));
        try {
          const st = lstatSync(leafPath);
          if (!st.isSymbolicLink()) {
            return { canonical: leafPath, realpathSucceeded: true, resolvedByRealpath: false };
          }
        } catch {
          // Entry disappeared or is unreadable; fall through to realpathSync.
        }
      }
      try {
        return {
          canonical: realpathSync(absolute),
          realpathSucceeded: true,
          resolvedByRealpath: true,
        };
      } catch {
        // Keep unresolved absolute path when the entry disappeared or is unreadable.
        return { canonical: absolute, realpathSucceeded: false, resolvedByRealpath: false };
      }
    };

    return (relativePath: string): boolean => {
      const cached = cache.get(relativePath);
      if (cached !== undefined) {
        return cached;
      }

      const absolute = path.resolve(workspaceRoot, relativePath);
      const resolved = resolveCanonicalCandidate(absolute);
      let { canonical } = resolved;

      if (restrictToWorkspace) {
        // When realpath succeeded and the roots canonicalized cleanly, both sides
        // are already canonical so lexical prefix comparison avoids redundant
        // realpathSync calls. Otherwise (e.g. a dangling symlink), fall back to
        // full canonicalize containment so symlink escapes still fail closed.
        const allowed =
          resolved.realpathSucceeded && canonicalWorkspace !== undefined
            ? isWithinRoot(canonical, canonicalWorkspace, { canonicalize: false }) ||
              (canonicalSessionFilesRoot !== undefined &&
                isWithinRoot(canonical, canonicalSessionFilesRoot, { canonicalize: false })) ||
              (canonicalWebViewDownloadsRoot !== undefined &&
                isWithinRoot(canonical, canonicalWebViewDownloadsRoot, { canonicalize: false }))
            : isWithinRoot(canonical, workspaceRoot) ||
              isSpiritDataInternalReadPath(canonical, this.ctx.context.spiritDataDir);
        if (!allowed) {
          cache.set(relativePath, true);
          return true;
        }
      }

      const isDisallowedByRules = (candidate: string): boolean => {
        if (!compiledRules) {
          return false;
        }
        const matched = compiledRules.matchDenyOrAsk(candidate, excludeExplicitAsk);
        if (!matched) {
          return false;
        }
        if (matched.action === "deny") {
          return true;
        }
        if (this.sessionApprovals.size === 0) {
          return true;
        }
        // Session approvals are keyed by exact realpath; on case-insensitive filesystems,
        // confirm canonical casing via realpathSync before consulting session memory.
        if (!resolved.resolvedByRealpath && resolved.realpathSucceeded) {
          try {
            canonical = realpathSync(absolute);
          } catch {
            // Keep leafPath when realpath fails.
          }
        }
        return !this.sessionApprovals.has(
          sessionApprovalKey({ kind: "read_file", path: canonical }),
        );
      };

      const excluded =
        isDisallowedByRules(canonical) || (canonical !== absolute && isDisallowedByRules(absolute));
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
    let fileContentPreview;
    try {
      fileContentPreview = await buildApprovalFileContentPreview(canonical, operation);
    } catch {
      fileContentPreview = undefined;
    }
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
   * A stale patch or missing target may prevent a preview. Authorization can still use the text
   * prompt.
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

  /** The loader caches by mtime and returns a new warnings array on each reload. */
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
    generated = false,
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
    if (generated || this.isAllowedReadLocation(canonical) || foldAskToAllow) {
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

  /** Only applies when no read_file rule matches. */
  private isAllowedReadLocation(canonical: string): boolean {
    return (
      isWithinRoot(canonical, canonicalWorkspaceRoot(this.ctx.workspaceRoot)) ||
      isInsideSpiritManagedUserArea(canonical, this.ctx.context) ||
      isSpiritDataInternalReadPath(canonical, this.ctx.context.spiritDataDir)
    );
  }
}
