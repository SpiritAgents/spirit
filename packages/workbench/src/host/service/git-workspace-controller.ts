import path from "node:path";

import type { LocalFileComposerRoute } from "@spiritagent/api/local-file-composer-route";
import type {
  CheckoutGitBranchRequest,
  CommitChangesRequest,
  DesktopGitSnapshot,
  DesktopSnapshot,
  DesktopWorkspaceListItem,
  ForgetWorkspaceRequest,
  GitCommitMessageSnapshot,
  GitHistorySnapshot,
  GitWorkingTreeSnapshot,
  HostTextFileStatResult,
  QueryWorkspaceFileReferenceSuggestionsRequest,
  ReadGitCommitMessageRequest,
  ReadGitHistoryRequest,
  ReadWorkspaceTextFileOptions,
  RememberWorkspaceRequest,
  SubmitGitChipRequest,
  WorkspaceContentInvalidation,
  WorkspaceContentSearchRequest,
  WorkspaceContentSearchResult,
  WorkspaceExplorerListResult,
  WorkspaceFileReferenceIndexSnapshot,
  WorkspaceFileReferenceSuggestionsResponse,
  WorkspaceReadTextFileResult,
  WriteHostTextFileRequest,
  WriteWorkspaceTextFileRequest,
} from "@spiritagent/api/types";
import type { WorkLocationKind } from "@spiritagent/api/work-location";
import i18n from "@spiritagent/i18n/host";
import { isSessionBundleBusy } from "@spiritagent/sessions/host/direct-media-turn";
import { submitGitChipCommand } from "@spiritagent/sessions/host/host-git-chip-commands";
import { prefetchScopedGitBeforeGlobalWorkspaceChange } from "@spiritagent/sessions/host/host-pane-workspace";
import {
  checkoutGitBranchCommand,
  commitChangesCommand,
  createWorkspaceEntryCommand,
  forceDeleteWorkspaceEntryCommand,
  forgetWorkspaceRootCommand,
  getWorkspaceFileReferenceIndexCommand,
  listWorkspaceExplorerChildrenCommand,
  listWorkspaceFileReferenceSuggestionsCommand,
  mergeWorktreeToMainCommand,
  moveWorkspaceEntryCommand,
  openPathInDefaultAppCommand,
  primeWorkspaceFileReferenceIndexCommand,
  pushGitBranchCommand,
  readGitCommitMessageCommand,
  readGitHistoryCommand,
  readGitWorkingTreeCommand,
  readHostTextFileCommand,
  readWorkspaceTextFileCommand,
  refreshGitSnapshotCommand,
  rememberWorkspaceRootCommand,
  renameWorkspaceEntryCommand,
  revealWorkspaceEntryCommand,
  searchWorkspaceContentCommand,
  statHostTextFileCommand,
  trashWorkspaceEntryCommand,
  writeHostTextFileCommand,
  writeWorkspaceTextFileCommand,
  type HostWorkspaceGitCommandContext,
} from "@spiritagent/sessions/host/host-workspace-git-commands";
import {
  onSharedDesktopServerClientConnected,
  sharedDesktopServerClient,
} from "@spiritagent/sessions/host/remote-runtime";
import type { ServerRpcClient } from "@spiritagent/sessions/host/server-connector";
import { sameWorkspaceRoot } from "@spiritagent/sessions/host/service-utils";
import type { SessionBundle } from "@spiritagent/sessions/host/session-bundle";
import {
  normalizeWorkspaceBinding,
  resolveDesktopHomeDirectory,
  saveConfig,
  spiritDataDir,
} from "@spiritagent/sessions/host/storage";
import { applyToolFileChange } from "@spiritagent/sessions/host/tool-file-change";
import {
  needsHostWorkspaceRootSync,
  resolveEffectiveWorkspaceRoot,
} from "@spiritagent/sessions/host/workspace-root-sync";
import {
  gitWorkingTreeFingerprint,
  nextWorkspaceContentInvalidation,
  toWorkspaceRelativePosixPath,
} from "@spiritagent/sessions/lib/workspace-content-invalidation";
import {
  classifyLocalFileComposerRoute as resolveLocalFileComposerRoute,
  type HostRecordedFileChange,
} from "@spiritagent/workspace";
import {
  applyGitRevision,
  createWorkspaceGitWorktree,
  readPrimaryRepoRoot,
  readWorkspaceGitSnapshot,
  workspaceGitSnapshotsEqual,
} from "@spiritagent/workspace/git";

import type { WorkbenchServiceContext } from "./service-context.js";

const WORKSPACES_CHANGED_NOTIFICATION = "workspaces.changed";

function parseWorkspaceListPayload(payload: unknown): DesktopWorkspaceListItem[] {
  const raw =
    typeof payload === "object" && payload !== null && "workspaces" in payload
      ? (payload as { workspaces?: unknown }).workspaces
      : payload;
  if (!Array.isArray(raw)) {
    return [];
  }
  const items: DesktopWorkspaceListItem[] = [];
  for (const entry of raw) {
    if (
      typeof entry === "object" &&
      entry !== null &&
      typeof (entry as { path?: unknown }).path === "string" &&
      typeof (entry as { label?: unknown }).label === "string"
    ) {
      items.push({
        path: (entry as { path: string }).path,
        label: (entry as { label: string }).label,
      });
    }
  }
  return items;
}

export class GitWorkspaceController {
  private gitRefreshInFlight: Promise<void> | null = null;
  private gitRefreshQueued = false;
  private workspaceContentInvalidation: WorkspaceContentInvalidation | undefined;
  private workspaceContentInvalidationWorkspaceRoot = "";
  private cachedClientGitSnapshot:
    | {
        sourceGit: DesktopGitSnapshot;
        selectedBranch: string | undefined;
        workLocation: WorkLocationKind;
        snapshot: DesktopGitSnapshot;
      }
    | undefined;
  private subscribedClient: ServerRpcClient | undefined;
  private unsubscribeClientNotifications: (() => void) | undefined;
  private readonly stopClientConnectedListener: () => void;
  private disposed = false;

  constructor(private readonly ctx: WorkbenchServiceContext) {
    this.stopClientConnectedListener = onSharedDesktopServerClientConnected((client) => {
      this.attachDaemonNotificationClient(client);
    });
  }

  shutdown(): void {
    this.disposed = true;
    this.stopClientConnectedListener();
    this.unsubscribeClientNotifications?.();
    this.unsubscribeClientNotifications = undefined;
    this.subscribedClient = undefined;
  }

  private attachDaemonNotificationClient(client: ServerRpcClient): void {
    if (this.disposed || this.subscribedClient === client) {
      return;
    }
    this.unsubscribeClientNotifications?.();
    this.subscribedClient = client;
    this.unsubscribeClientNotifications = client.onNotification((notification) => {
      if (notification.method === WORKSPACES_CHANGED_NOTIFICATION) {
        this.applyWorkspacesChangedNotification(notification.params);
      }
    });
  }

  private applyWorkspacesChangedNotification(params: unknown): void {
    if (this.disposed) {
      return;
    }
    const state = this.ctx.state();
    if (!state) {
      return;
    }
    const workspaces = parseWorkspaceListPayload(params);
    state.availableWorkspaces = workspaces;
    state.config = {
      ...state.config,
      recentWorkspaces: workspaces.map((entry) => entry.path),
    };
    this.ctx.runtime.emitLiveSnapshotUpdate();
  }

  async listAvailableWorkspaces(): Promise<DesktopWorkspaceListItem[]> {
    const client = await sharedDesktopServerClient(spiritDataDir());
    this.attachDaemonNotificationClient(client);
    const response = await client.call("workspaces.list", {});
    return parseWorkspaceListPayload(response);
  }

  async rememberWorkspaceInDaemon(workspaceRoot: string): Promise<DesktopWorkspaceListItem[]> {
    const client = await sharedDesktopServerClient(spiritDataDir());
    this.attachDaemonNotificationClient(client);
    const response = await client.call("workspaces.remember", { workspaceRoot });
    return parseWorkspaceListPayload(response);
  }

  async forgetWorkspaceInDaemon(workspaceRoot: string): Promise<DesktopWorkspaceListItem[]> {
    const client = await sharedDesktopServerClient(spiritDataDir());
    this.attachDaemonNotificationClient(client);
    const response = await client.call("workspaces.forget", { workspaceRoot });
    return parseWorkspaceListPayload(response);
  }

  workspaceGitCommandContext(): HostWorkspaceGitCommandContext {
    return {
      runSerialized: <T>(work: () => Promise<T>, label?: string) =>
        this.ctx.runSerialized(work, label),
      ensureInitialized: (workspaceRootOverride, options) =>
        this.ctx.ensureInitialized(workspaceRootOverride, options),
      requireState: () => this.ctx.requireState(),
      isRuntimeBusy: () => this.ctx.isActiveRuntimeBusy(),
      activeBundle: () => this.ctx.activeBundle(),
      activeSessionId: () => this.ctx.sessionRegistry.activeSessionId(),
      bundleRuntimeIsBusy: (sessionId) =>
        isSessionBundleBusy(this.ctx.sessionRegistry.get(sessionId)),
      bundleForSessionId: (sessionId) => this.ctx.sessionRegistry.get(sessionId),
      refreshGitState: () => this.refreshGitState(),
      refreshRuntimeForActiveBundle: () =>
        this.ctx.runtime.refreshRuntimeForBundle(this.ctx.activeBundle()),
      syncActiveRuntimePointer: () => {},
      startDreamCollectorIfNeeded: () => this.ctx.automationsTasks.startDreamCollectorIfNeeded(),
      runCoalescedGitRefresh: () => this.runCoalescedGitRefresh(),
      hasState: () => Boolean(this.ctx.state()),
      buildSnapshot: () => this.ctx.runtime.buildSnapshot(),
      clearCodeCompletionStateForWorkspace: (workspaceRoot) =>
        this.ctx.providers.clearCodeCompletionState(workspaceRoot),
      rememberWorkspaceInDaemon: (workspaceRoot) => this.rememberWorkspaceInDaemon(workspaceRoot),
      forgetWorkspaceInDaemon: (workspaceRoot) => this.forgetWorkspaceInDaemon(workspaceRoot),
      allowedHostFileRoots: () => this.collectAllowedHostFileRoots(),
    };
  }

  private collectAllowedHostFileRoots(): string[] {
    const state = this.ctx.state();
    const roots = new Set<string>();
    if (state?.workspaceRoot?.trim()) {
      roots.add(state.workspaceRoot.trim());
    }
    for (const entry of state?.availableWorkspaces ?? []) {
      if (entry.path?.trim()) {
        roots.add(entry.path.trim());
      }
    }
    for (const root of state?.config.recentWorkspaces ?? []) {
      if (root?.trim()) {
        roots.add(root.trim());
      }
    }
    for (const bundle of this.ctx.sessionRegistry.all()) {
      if (bundle.workspaceRoot?.trim()) {
        roots.add(bundle.workspaceRoot.trim());
      }
      if (bundle.worktreePath?.trim()) {
        roots.add(bundle.worktreePath.trim());
      }
    }
    return [...roots];
  }

  async rememberWorkspaceRoot(request: RememberWorkspaceRequest): Promise<DesktopSnapshot> {
    return rememberWorkspaceRootCommand(this.workspaceGitCommandContext(), request);
  }

  async forgetWorkspace(request: ForgetWorkspaceRequest): Promise<DesktopSnapshot> {
    return forgetWorkspaceRootCommand(this.workspaceGitCommandContext(), request);
  }

  async commitChanges(request: CommitChangesRequest): Promise<DesktopSnapshot> {
    return commitChangesCommand(this.workspaceGitCommandContext(), request);
  }

  async submitGitChip(request: SubmitGitChipRequest): Promise<DesktopSnapshot> {
    const snapshot = await submitGitChipCommand(
      this.ctx.extensions.extensionCommandContext(),
      request,
    );
    void this.runCoalescedGitRefresh();
    return snapshot;
  }

  async checkoutGitBranch(request: CheckoutGitBranchRequest): Promise<DesktopSnapshot> {
    return checkoutGitBranchCommand(this.workspaceGitCommandContext(), request);
  }

  async mergeWorktreeToMain(): Promise<DesktopSnapshot> {
    return mergeWorktreeToMainCommand(this.workspaceGitCommandContext());
  }

  async pushGitBranch(): Promise<DesktopSnapshot> {
    return pushGitBranchCommand(this.workspaceGitCommandContext());
  }

  async refreshGitSnapshot(): Promise<DesktopSnapshot | null> {
    return refreshGitSnapshotCommand(this.workspaceGitCommandContext());
  }

  async listWorkspaceExplorerChildren(relativePath: string): Promise<WorkspaceExplorerListResult> {
    return listWorkspaceExplorerChildrenCommand(this.workspaceGitCommandContext(), relativePath);
  }

  async readGitWorkingTree(): Promise<GitWorkingTreeSnapshot> {
    return readGitWorkingTreeCommand(this.workspaceGitCommandContext());
  }

  async readGitHistory(request: ReadGitHistoryRequest = {}): Promise<GitHistorySnapshot> {
    return readGitHistoryCommand(this.workspaceGitCommandContext(), request);
  }

  async readGitCommitMessage(
    request: ReadGitCommitMessageRequest,
  ): Promise<GitCommitMessageSnapshot> {
    return readGitCommitMessageCommand(this.workspaceGitCommandContext(), request);
  }

  async listWorkspaceFileReferenceSuggestions(
    request: QueryWorkspaceFileReferenceSuggestionsRequest,
  ): Promise<WorkspaceFileReferenceSuggestionsResponse> {
    return listWorkspaceFileReferenceSuggestionsCommand(this.workspaceGitCommandContext(), request);
  }

  async primeWorkspaceFileReferenceIndex(): Promise<void> {
    return primeWorkspaceFileReferenceIndexCommand(this.workspaceGitCommandContext());
  }

  async getWorkspaceFileReferenceIndex(): Promise<WorkspaceFileReferenceIndexSnapshot> {
    return getWorkspaceFileReferenceIndexCommand(this.workspaceGitCommandContext());
  }

  async readWorkspaceTextFile(
    relativePath: string,
    options?: ReadWorkspaceTextFileOptions,
  ): Promise<WorkspaceReadTextFileResult> {
    return readWorkspaceTextFileCommand(this.workspaceGitCommandContext(), relativePath, options);
  }

  async searchWorkspaceContent(
    request: WorkspaceContentSearchRequest,
  ): Promise<WorkspaceContentSearchResult> {
    return searchWorkspaceContentCommand(this.workspaceGitCommandContext(), request);
  }

  async writeWorkspaceTextFile(request: WriteWorkspaceTextFileRequest): Promise<void> {
    return writeWorkspaceTextFileCommand(this.workspaceGitCommandContext(), request);
  }

  async revealWorkspaceEntry(relativePath: string, workspaceRoot?: string): Promise<void> {
    return revealWorkspaceEntryCommand(
      this.workspaceGitCommandContext(),
      relativePath,
      workspaceRoot,
    );
  }

  async openPathInDefaultApp(absolutePath: string): Promise<void> {
    return openPathInDefaultAppCommand(this.workspaceGitCommandContext(), absolutePath);
  }

  async renameWorkspaceEntry(
    relativePath: string,
    newName: string,
  ): Promise<{ relativePath: string }> {
    return renameWorkspaceEntryCommand(this.workspaceGitCommandContext(), relativePath, newName);
  }

  async createWorkspaceEntry(
    parentDirectoryRel: string,
    name: string,
    kind: "file" | "dir",
  ): Promise<{ relativePath: string }> {
    return createWorkspaceEntryCommand(
      this.workspaceGitCommandContext(),
      parentDirectoryRel,
      name,
      kind,
    );
  }

  async moveWorkspaceEntry(
    relativePath: string,
    targetDirectoryRel: string,
  ): Promise<{ relativePath: string }> {
    return moveWorkspaceEntryCommand(
      this.workspaceGitCommandContext(),
      relativePath,
      targetDirectoryRel,
    );
  }

  async trashWorkspaceEntry(relativePath: string): Promise<void> {
    return trashWorkspaceEntryCommand(this.workspaceGitCommandContext(), relativePath);
  }

  async forceDeleteWorkspaceEntry(relativePath: string): Promise<void> {
    return forceDeleteWorkspaceEntryCommand(this.workspaceGitCommandContext(), relativePath);
  }

  async readHostTextFile(absolutePath: string): Promise<WorkspaceReadTextFileResult> {
    return readHostTextFileCommand(this.workspaceGitCommandContext(), absolutePath);
  }

  async writeHostTextFile(request: WriteHostTextFileRequest): Promise<void> {
    return writeHostTextFileCommand(this.workspaceGitCommandContext(), request);
  }

  async statHostTextFile(absolutePath: string): Promise<HostTextFileStatResult> {
    return statHostTextFileCommand(this.workspaceGitCommandContext(), absolutePath);
  }

  async classifyLocalFileComposerRoute(absolutePath: string): Promise<LocalFileComposerRoute> {
    await this.ctx.ensureInitialized(undefined, { fastPath: true });
    const { assertAllowedHostFilePath } = await import("@spiritagent/workspace/host-text-file");
    const canonical = await assertAllowedHostFilePath(absolutePath, {
      allowedRoots: this.collectAllowedHostFileRoots(),
      spiritDataDir: spiritDataDir(),
    });
    return resolveLocalFileComposerRoute(canonical);
  }

  buildClientGitSnapshot(): DesktopGitSnapshot {
    const state = this.ctx.requireState();
    const bundle = this.ctx.activeBundle();
    const selectedBranch = bundle.pendingGitBranch ?? state.git.branch;
    const cached = this.cachedClientGitSnapshot;
    if (
      cached &&
      cached.sourceGit === state.git &&
      cached.selectedBranch === selectedBranch &&
      cached.workLocation === bundle.workLocation
    ) {
      return cached.snapshot;
    }
    const snapshot: DesktopGitSnapshot = {
      ...state.git,
      ...(selectedBranch ? { selectedBranch } : {}),
      workLocation: bundle.workLocation,
    };
    this.cachedClientGitSnapshot = {
      sourceGit: state.git,
      selectedBranch,
      workLocation: bundle.workLocation,
      snapshot,
    };
    return snapshot;
  }

  workspaceContentInvalidationFor(workspaceRoot: string): WorkspaceContentInvalidation | undefined {
    if (
      this.workspaceContentInvalidation &&
      this.workspaceContentInvalidationWorkspaceRoot === workspaceRoot
    ) {
      return this.workspaceContentInvalidation;
    }
    return undefined;
  }

  async refreshGitState(options: { resetRevision?: boolean } = {}): Promise<void> {
    const state = this.ctx.state();
    if (!state) {
      return;
    }
    const previousFingerprint = gitWorkingTreeFingerprint(state.git);
    const snapshot = await readWorkspaceGitSnapshot(state.workspaceRoot);
    if (!options.resetRevision && workspaceGitSnapshotsEqual(state.git, snapshot)) {
      return;
    }
    state.git = applyGitRevision(snapshot, state.git.revision ?? 0, {
      reset: options.resetRevision === true,
    });
    if (gitWorkingTreeFingerprint(state.git) !== previousFingerprint) {
      this.noteWorkspaceContentInvalidation([], "git-working-tree");
    }
  }

  private noteWorkspaceContentInvalidation(
    paths: readonly string[],
    reason: WorkspaceContentInvalidation["reason"],
  ): void {
    const workspaceRoot = this.ctx.state()?.workspaceRoot ?? "";
    const current =
      workspaceRoot === this.workspaceContentInvalidationWorkspaceRoot
        ? this.workspaceContentInvalidation
        : undefined;
    this.workspaceContentInvalidationWorkspaceRoot = workspaceRoot;
    this.workspaceContentInvalidation = nextWorkspaceContentInvalidation(current, paths, reason);
  }

  applyRecordedWorkspaceFileChange(bundle: SessionBundle, change: HostRecordedFileChange): void {
    void applyToolFileChange(
      {
        state: () => this.ctx.state(),
        activeSessionId: () => this.ctx.sessionRegistry.activeSessionId(),
      },
      bundle,
      change,
    ).then(() => {
      this.publishWorkspaceFileMutation(change);
    });
  }

  private publishWorkspaceFileMutation(change: HostRecordedFileChange): void {
    const state = this.ctx.state();
    if (!state) {
      return;
    }
    const relativePath = toWorkspaceRelativePosixPath(state.workspaceRoot, change.resolvedPath);
    this.noteWorkspaceContentInvalidation(relativePath ? [relativePath] : [], "agent-file-change");
    void this.runCoalescedGitRefresh()
      .catch(() => {})
      .finally(() => {
        this.ctx.runtime.emitLiveSnapshotUpdate();
      });
  }

  async runCoalescedGitRefresh(options: { resetRevision?: boolean } = {}): Promise<void> {
    if (this.gitRefreshInFlight) {
      this.gitRefreshQueued = true;
      return this.gitRefreshInFlight;
    }

    this.gitRefreshInFlight = (async () => {
      try {
        do {
          this.gitRefreshQueued = false;
          await this.refreshGitState(options);
        } while (this.gitRefreshQueued);
      } finally {
        this.gitRefreshInFlight = null;
      }
    })();

    return this.gitRefreshInFlight;
  }

  async executeWorktreeBootstrapForActiveBundle(userPrompt: string): Promise<void> {
    const state = this.ctx.requireState();
    const bundle = this.ctx.activeBundle();

    const repoRoot = await readPrimaryRepoRoot(state.workspaceRoot);
    const worktreeContext = await readWorkspaceGitSnapshot(state.workspaceRoot);
    if (worktreeContext.isWorktreeSession) {
      throw new Error(i18n.t("error.alreadyInWorktree"));
    }

    const baseBranch = bundle.pendingGitBranch ?? state.git.branch;
    if (!baseBranch) {
      throw new Error(i18n.t("error.cannotDetermineBaseBranch"));
    }

    const names = await this.generateWorktreeNamesFromModel(userPrompt, baseBranch, repoRoot);
    const created = await createWorkspaceGitWorktree(repoRoot, names, baseBranch);

    bundle.pendingGitBranch = undefined;
    bundle.workLocation = "local";
    bundle.workspaceRoot = created.worktreePath;

    await this.adoptWorkspaceRootForActiveBundle(created.worktreePath);
    this.ctx.automationsTasks.startDreamCollectorIfNeeded();
  }

  async syncHostWorkspaceRootToActiveBundle(
    bundle: SessionBundle = this.ctx.activeBundle(),
  ): Promise<boolean> {
    const state = this.ctx.requireState();
    if (!needsHostWorkspaceRootSync(bundle, state)) {
      return false;
    }
    await this.adoptWorkspaceRootForActiveBundle(resolveEffectiveWorkspaceRoot(bundle, state));
    return true;
  }

  async adoptWorkspaceRootForActiveBundle(
    workspaceRoot: string,
    options?: { deferHeavyWork?: boolean },
  ): Promise<void> {
    const resolved = path.resolve(workspaceRoot);
    const state = this.ctx.requireState();
    const bundle = this.ctx.activeBundle();
    const switchingWorkspace = !sameWorkspaceRoot(state.workspaceRoot, resolved);

    if (this.ctx.sessions.visiblePaneSessionIds().length > 1) {
      await prefetchScopedGitBeforeGlobalWorkspaceChange(
        this.ctx.sessions.paneWorkspaceContext(),
        resolved,
        "project",
      );
      this.ctx.sessions.clearPaneSessionSliceCache();
    }

    if (switchingWorkspace) {
      this.ctx.setLastRuntimeError("");
      this.ctx.setToolExecutor(undefined);
      this.ctx.runtime.resetStreamingPlacementState(true);
    }

    state.workspaceRoot = resolved;
    bundle.workspaceRoot = resolved;
    this.ctx.automationsTasks.syncTasksWatcher();

    const gitPromise = readWorkspaceGitSnapshot(resolved);
    await this.ctx.runtime.syncPlanStateForBundle(bundle);

    if (options?.deferHeavyWork) {
      state.git = applyGitRevision(await gitPromise, 0, { reset: true });
      void this.ctx.automationsTasks.evaluateWorkspaceTasksTrust("adopt");
      void this.ctx.conversation.evaluateWorkspaceMcpTrust();
      await this.ctx.sessions.ensureVisiblePaneScopedGit();
      void this.ctx.runSerialized(async () => {
        await this.completeWorkspaceAdoptionFollowUp(bundle, resolved, switchingWorkspace);
      });
      return;
    }

    const [git] = await Promise.all([
      gitPromise,
      this.ctx.runtime.refreshRuntimeForBundle(bundle, { skipPlanSync: true }),
    ]);
    state.git = applyGitRevision(git, 0, { reset: true });
    void this.ctx.automationsTasks.evaluateWorkspaceTasksTrust("adopt");
    void this.ctx.conversation.evaluateWorkspaceMcpTrust();
    if (switchingWorkspace) {
      this.ctx.extensions.notifyWorkspaceStartup(resolved);
    }
    await this.ctx.sessions.ensureVisiblePaneScopedGit();
  }

  private async completeWorkspaceAdoptionFollowUp(
    bundle: SessionBundle,
    workspaceRoot: string,
    switchingWorkspace: boolean,
  ): Promise<void> {
    await this.ctx.runtime.refreshRuntimeForBundle(bundle, { skipPlanSync: true });
    if (switchingWorkspace) {
      this.ctx.extensions.notifyWorkspaceStartup(workspaceRoot);
    }
  }

  async adoptNoWorkspaceBindingForActiveBundle(options?: {
    deferHeavyWork?: boolean;
  }): Promise<void> {
    const state = this.ctx.requireState();
    const bundle = this.ctx.activeBundle();
    const home = resolveDesktopHomeDirectory();
    const switchingWorkspace = !sameWorkspaceRoot(state.workspaceRoot, home);
    const previousBinding = normalizeWorkspaceBinding(state.workspaceBinding);

    if (this.ctx.sessions.visiblePaneSessionIds().length > 1) {
      await prefetchScopedGitBeforeGlobalWorkspaceChange(
        this.ctx.sessions.paneWorkspaceContext(),
        home,
        "none",
      );
      this.ctx.sessions.clearPaneSessionSliceCache();
    }

    if (switchingWorkspace) {
      this.ctx.setLastRuntimeError("");
      this.ctx.setToolExecutor(undefined);
      this.ctx.runtime.resetStreamingPlacementState(true);
    }

    let lastProjectWorkspaceRoot = state.config.lastProjectWorkspaceRoot;
    if (
      previousBinding === "project" &&
      state.workspaceRoot &&
      !sameWorkspaceRoot(state.workspaceRoot, home)
    ) {
      lastProjectWorkspaceRoot = state.workspaceRoot;
    }

    state.workspaceBinding = "none";
    state.workspaceRoot = home;
    bundle.workspaceRoot = home;
    bundle.workspaceBinding = "none";
    bundle.scopedGit = undefined;
    this.ctx.automationsTasks.syncTasksWatcher();

    state.config = {
      ...state.config,
      workspaceBinding: "none",
      ...(lastProjectWorkspaceRoot ? { lastProjectWorkspaceRoot } : {}),
    };

    const gitPromise = readWorkspaceGitSnapshot(home);
    await Promise.all([saveConfig(state.config), this.ctx.runtime.syncPlanStateForBundle(bundle)]);

    if (options?.deferHeavyWork) {
      const git = applyGitRevision(await gitPromise, 0, { reset: true });
      git.workLocation = bundle.workLocation;
      state.git = git;
      void this.ctx.automationsTasks.evaluateWorkspaceTasksTrust("adopt");
      await this.ctx.sessions.ensureVisiblePaneScopedGit();
      void this.ctx.runSerialized(async () => {
        await this.completeWorkspaceAdoptionFollowUp(bundle, home, switchingWorkspace);
      });
      return;
    }

    const [rawGit] = await Promise.all([
      gitPromise,
      this.ctx.runtime.refreshRuntimeForBundle(bundle, { skipPlanSync: true }),
    ]);
    const git = applyGitRevision(rawGit, 0, { reset: true });
    git.workLocation = bundle.workLocation;
    state.git = git;
    void this.ctx.automationsTasks.evaluateWorkspaceTasksTrust("adopt");
    if (switchingWorkspace) {
      this.ctx.extensions.notifyWorkspaceStartup(home);
    }
    await this.ctx.sessions.ensureVisiblePaneScopedGit();
  }

  private async generateWorktreeNamesFromModel(
    userPrompt: string,
    baseBranch: string,
    repoRoot: string,
  ): Promise<{ worktreeName: string; branchName: string }> {
    const state = this.ctx.requireState();
    return this.ctx.providers.providerWorktreeGenerateNames({
      task: userPrompt,
      baseBranch,
      repoRoot,
      workspaceRoot: state.workspaceRoot,
    });
  }
}
