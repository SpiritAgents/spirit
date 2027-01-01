import path from "node:path";

import type { LocalFileComposerRoute } from "@spiritagent/api/local-file-composer-route";
import type {
  CheckoutGitBranchRequest,
  CommitChangesRequest,
  DesktopDreamOverviewItem,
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
import { isSessionBundleBusy } from "@spiritagent/sessions/host/session-bundle";
import { submitGitChipCommand } from "@spiritagent/sessions/host/host-git-chip-commands";
import { prefetchScopedGitBeforeGlobalWorkspaceChange } from "@spiritagent/sessions/host/host-pane-workspace";
import {
  checkoutGitBranchCommand,
  commitChangesCommand,
  createWorkspaceEntryCommand,
  forceDeleteWorkspaceEntryCommand,
  forgetWorkspaceRootCommand,
  getWorkspaceFileReferenceIndexCommand,
  listDreamsOverviewCommand,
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
import {
  normalizeWorkspaceRootKey,
  sameWorkspaceRoot,
} from "@spiritagent/sessions/host/service-utils";
import type { SessionBundle } from "@spiritagent/sessions/host/session-bundle";
import {
  normalizeWorkspaceBinding,
  resolveDesktopHomeDirectory,
  saveConfig,
  spiritDataDir,
} from "@spiritagent/sessions/host/storage";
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
  type WorkspaceGitSnapshotRead,
} from "@spiritagent/workspace/git";

import type { WorkbenchServiceContext } from "./service-context.js";
import { scopeToSession } from "./session-scope.js";

const WORKSPACES_CHANGED_NOTIFICATION = "workspaces.changed";
const SESSION_BACKGROUND_CHANGED_NOTIFICATION = "session.backgroundChanged";
const SESSION_WORKSPACE_CHANGED_NOTIFICATION = "session.workspaceChanged";

interface SessionWorkspaceChangedPayload {
  sessionId: string;
  sessionKind: string;
  previousWorkspaceRoot: string;
  workspaceRoot: string;
  workspaceBinding: "project" | "none";
  workLocation: WorkLocationKind;
  gitBranch?: string;
  updatedAtUnixMs: number;
}

function parseSessionWorkspaceChangedPayload(
  payload: unknown,
): SessionWorkspaceChangedPayload | undefined {
  if (typeof payload !== "object" || payload === null) {
    return undefined;
  }
  const record = payload as Record<string, unknown>;
  const sessionId = typeof record["sessionId"] === "string" ? record["sessionId"].trim() : "";
  const sessionKind = typeof record["sessionKind"] === "string" ? record["sessionKind"].trim() : "";
  const workspaceRoot =
    typeof record["workspaceRoot"] === "string" ? record["workspaceRoot"].trim() : "";
  const previousWorkspaceRoot =
    typeof record["previousWorkspaceRoot"] === "string"
      ? record["previousWorkspaceRoot"].trim()
      : "";
  const workspaceBinding = record["workspaceBinding"] === "none" ? "none" : "project";
  const workLocation = record["workLocation"] === "worktree" ? "worktree" : "local";
  const updatedAtUnixMs =
    typeof record["updatedAtUnixMs"] === "number" ? record["updatedAtUnixMs"] : Date.now();
  const gitBranch =
    typeof record["gitBranch"] === "string" && record["gitBranch"].trim()
      ? record["gitBranch"].trim()
      : undefined;
  if (!sessionId || !workspaceRoot) {
    return undefined;
  }
  return {
    sessionId,
    sessionKind,
    previousWorkspaceRoot,
    workspaceRoot,
    workspaceBinding,
    workLocation,
    ...(gitBranch ? { gitBranch } : {}),
    updatedAtUnixMs,
  };
}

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

interface GitSnapshotReadOptions {
  forceFresh?: boolean;
  onWorkingTree?: (tree: GitWorkingTreeSnapshot) => void;
}

/** Work and results by workspace, shared by the controllers of every session. */
class WorkspaceGitCaches {
  readonly snapshotReads = new Map<string, Promise<WorkspaceGitSnapshotRead>>();
  readonly refreshes = new Map<string, { done: Promise<void>; queued: boolean }>();
  readonly contentInvalidations = new Map<string, WorkspaceContentInvalidation>();
  readonly clientSnapshots = new WeakMap<
    SessionBundle,
    {
      sourceGit: DesktopGitSnapshot;
      selectedBranch: string | undefined;
      workLocation: WorkLocationKind;
      snapshot: DesktopGitSnapshot;
    }
  >();
}

export class GitWorkspaceController {
  private subscribedClient: ServerRpcClient | undefined;
  private unsubscribeClientNotifications: (() => void) | undefined;
  private readonly stopClientConnectedListener: () => void;
  private readonly sessionWorkspaceChangeSeq = new Map<string, number>();
  private disposed = false;
  private readonly caches: WorkspaceGitCaches;

  constructor(
    private readonly ctx: WorkbenchServiceContext,
    sharedCaches?: WorkspaceGitCaches,
  ) {
    this.caches = sharedCaches ?? new WorkspaceGitCaches();
    // A controller made for one session leaves the daemon's notifications to the host's own.
    this.stopClientConnectedListener = sharedCaches
      ? () => {}
      : onSharedDesktopServerClientConnected((client) => {
          this.attachDaemonNotificationClient(client);
        });
  }

  /** The same commands for one loaded session, whatever is in the foreground. */
  forSession(sessionId: string | undefined): GitWorkspaceController {
    const ctx = scopeToSession(this.ctx, sessionId);
    return ctx === this.ctx ? this : new GitWorkspaceController(ctx, this.caches);
  }

  shutdown(): void {
    this.disposed = true;
    this.caches.snapshotReads.clear();
    this.sessionWorkspaceChangeSeq.clear();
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
      } else if (notification.method === SESSION_WORKSPACE_CHANGED_NOTIFICATION) {
        this.handleSessionWorkspaceChangedNotification(notification.params);
      } else if (notification.method === SESSION_BACKGROUND_CHANGED_NOTIFICATION) {
        this.handleBackgroundSessionChange(notification.params);
      }
    });
  }

  private handleBackgroundSessionChange(params: unknown): void {
    if (this.disposed || !params || typeof params !== "object") return;
    const { sessionId, running } = params as Record<string, unknown>;
    if (typeof sessionId !== "string" || typeof running !== "boolean") return;
    this.ctx.runtime.notifySessionListUpdated();
    if (running) return;
    this.ctx.runtime.retryRefusedRuntimeRefreshes();
    void this.ctx
      .runSerialized(async () => {
        if (!this.disposed) await this.ctx.sessions.reloadBackgroundSession(sessionId);
      })
      .catch((error: unknown) => {
        console.warn("[desktop-host] session.backgroundChanged sync failed", error);
      });
  }

  private isSessionViewed(sessionId: string): boolean {
    return (
      this.ctx.sessions.visiblePaneSessionIds().includes(sessionId) ||
      [...this.ctx.pages.viewedSessionIds()].includes(sessionId)
    );
  }

  private isSessionWorkspaceSyncFresh(sessionId: string, seq: number): boolean {
    return !this.disposed && this.sessionWorkspaceChangeSeq.get(sessionId) === seq;
  }

  private nextSessionWorkspaceChangeSeq(sessionId: string): number {
    const seq = (this.sessionWorkspaceChangeSeq.get(sessionId) ?? 0) + 1;
    this.sessionWorkspaceChangeSeq.set(sessionId, seq);
    return seq;
  }

  private handleSessionWorkspaceChangedNotification(params: unknown): void {
    if (this.disposed) {
      return;
    }
    const parsed = parseSessionWorkspaceChangedPayload(params);
    if (!parsed || parsed.sessionKind === "subagent") {
      return;
    }
    const seq = this.nextSessionWorkspaceChangeSeq(parsed.sessionId);
    void this.syncSessionWorkspaceFromDaemon(parsed, seq).catch((error: unknown) => {
      console.warn("[desktop-host] session.workspaceChanged sync failed", error);
    });
  }

  private async syncSessionWorkspaceFromDaemon(
    change: SessionWorkspaceChangedPayload,
    expectedSeq?: number,
  ): Promise<void> {
    const seq = expectedSeq ?? this.nextSessionWorkspaceChangeSeq(change.sessionId);
    if (!this.isSessionWorkspaceSyncFresh(change.sessionId, seq)) {
      return;
    }
    await this.ctx.runSerialized(async () => {
      if (!this.isSessionWorkspaceSyncFresh(change.sessionId, seq)) {
        return;
      }
      const state = this.ctx.state();
      if (!state) {
        return;
      }
      const resolvedRoot = path.resolve(change.workspaceRoot);
      const bundle = this.ctx.sessionRegistry.get(change.sessionId);

      if (bundle) {
        bundle.workspaceRoot = resolvedRoot;
        bundle.workspaceBinding = change.workspaceBinding;
        bundle.workLocation = "local";
        bundle.worktreePath = undefined;
        bundle.worktreeBranch = undefined;
        bundle.pendingGitBranch = undefined;
        bundle.toolExecutor = undefined;
        bundle.toolExecutorWorkspaceRoot = undefined;
        bundle.scopedGit = undefined;

        const isForeground = this.ctx.sessionRegistry.getActive() === bundle;
        if (isForeground) {
          const switchingWorkspace =
            !sameWorkspaceRoot(state.workspaceRoot, resolvedRoot) ||
            normalizeWorkspaceBinding(state.workspaceBinding) !== change.workspaceBinding;
          if (this.ctx.sessions.visiblePaneSessionIds().length > 1) {
            await prefetchScopedGitBeforeGlobalWorkspaceChange(
              this.ctx.sessions.paneWorkspaceContext(),
              resolvedRoot,
              change.workspaceBinding,
            );
            if (!this.isSessionWorkspaceSyncFresh(change.sessionId, seq)) {
              return;
            }
            if (this.ctx.sessionRegistry.getActive() !== bundle) {
              this.ctx.runtime.notifySessionListUpdated();
              return;
            }
            this.ctx.sessions.clearPaneSessionSliceCache();
          }
          const currentState = this.ctx.state();
          if (!currentState) {
            return;
          }
          this.ctx.setToolExecutor(undefined);
          this.ctx.runtime.keepWorkspaceForSessions();
          currentState.workspaceRoot = resolvedRoot;
          currentState.workspaceBinding = change.workspaceBinding;
          bundle.scopedGit = undefined;
          currentState.config = {
            ...currentState.config,
            workspaceBinding: change.workspaceBinding,
            ...(change.workspaceBinding === "project"
              ? { lastProjectWorkspaceRoot: resolvedRoot }
              : {}),
          };

          const [rawGit] = await Promise.all([
            this.readWorkspaceGitSnapshotCoalesced(resolvedRoot),
            this.ctx.runtime.refreshHostMetadata(),
            this.ctx.runtime.refreshLspSnapshot().catch(() => {}),
          ]);
          if (!this.isSessionWorkspaceSyncFresh(change.sessionId, seq)) {
            return;
          }
          if (this.ctx.sessionRegistry.getActive() !== bundle) {
            this.ctx.runtime.notifySessionListUpdated();
            return;
          }
          const stateAfterAwait = this.ctx.state();
          if (!stateAfterAwait) {
            return;
          }
          const git = applyGitRevision(rawGit, 0, { reset: true });
          git.workLocation = "local";
          stateAfterAwait.git = git;
          if (switchingWorkspace) {
            this.noteWorkspaceContentInvalidation(resolvedRoot, [], "git-working-tree");
            this.ctx.extensions.notifyWorkspaceStartup(resolvedRoot);
          }
          await this.ctx.sessions.ensureVisiblePaneScopedGit();
          if (!this.isSessionWorkspaceSyncFresh(change.sessionId, seq)) {
            return;
          }
          if (this.ctx.sessionRegistry.getActive() !== bundle) {
            this.ctx.runtime.notifySessionListUpdated();
            return;
          }
          this.ctx.runtime.emitLiveSnapshotUpdate();
        } else if (this.isSessionViewed(change.sessionId)) {
          const matchesForeground =
            sameWorkspaceRoot(resolvedRoot, state.workspaceRoot) &&
            change.workspaceBinding === normalizeWorkspaceBinding(state.workspaceBinding);
          if (!matchesForeground) {
            const rawGit = await this.readWorkspaceGitSnapshotCoalesced(resolvedRoot);
            if (!this.isSessionWorkspaceSyncFresh(change.sessionId, seq)) {
              return;
            }
            if (this.ctx.sessionRegistry.getActive() === bundle) {
              this.ctx.runtime.notifySessionListUpdated();
              return;
            }
            const currentState = this.ctx.state();
            if (!currentState) {
              return;
            }
            const stillVisible = this.isSessionViewed(change.sessionId);
            const nowMatchesForeground =
              sameWorkspaceRoot(resolvedRoot, currentState.workspaceRoot) &&
              change.workspaceBinding === normalizeWorkspaceBinding(currentState.workspaceBinding);
            if (stillVisible && !nowMatchesForeground) {
              const git = applyGitRevision(rawGit, 0, { reset: true });
              git.workLocation = "local";
              bundle.scopedGit = git;
              await this.ctx.runtime.loadWorkspaceMetadata({
                workspaceRoot: resolvedRoot,
                workspaceBinding: change.workspaceBinding,
              });
            }
          }
          this.ctx.sessions.clearPaneSessionSliceCache();
          this.ctx.runtime.emitLiveSnapshotUpdate();
        }
      }

      if (!this.isSessionWorkspaceSyncFresh(change.sessionId, seq)) {
        return;
      }
      // Regroup the moved thread in the sidebar immediately.
      this.ctx.runtime.notifySessionListUpdated();
    }, "git.syncSessionWorkspaceFromDaemon");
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
      refreshGitState: (options) => this.refreshGitState({ ...options, forceFresh: true }),
      refreshRuntimeForActiveBundle: () =>
        this.ctx.runtime.refreshRuntimeForBundle(this.ctx.activeBundle()),
      syncActiveRuntimePointer: () => {},
      startDreamCollectorIfNeeded: () => this.ctx.dreams.startDreamCollectorIfNeeded(),
      runCoalescedGitRefresh: () => this.runCoalescedGitRefresh(),
      hasState: () => Boolean(this.ctx.state()),
      buildSnapshot: () => this.ctx.runtime.buildSnapshot(),
      rememberWorkspaceInDaemon: (workspaceRoot) =>
        this.ctx.gitWorkspace.rememberWorkspaceInDaemon(workspaceRoot),
      forgetWorkspaceInDaemon: (workspaceRoot) =>
        this.ctx.gitWorkspace.forgetWorkspaceInDaemon(workspaceRoot),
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
    try {
      return await commitChangesCommand(this.workspaceGitCommandContext(), request);
    } finally {
      this.invalidateInFlightGitSnapshot(this.ctx.state()?.workspaceRoot);
    }
  }

  async submitGitChip(request: SubmitGitChipRequest): Promise<DesktopSnapshot> {
    if (!this.ctx.initialized()) {
      await this.ctx.ensureInitialized(undefined, { fastPath: true });
    }
    const bundle = this.ctx.activeBundle();
    await this.ctx.runtime.prepareTurn(bundle);
    // The foreground can change while the runtime is prepared.
    const session = scopeToSession(this.ctx, bundle.id);
    const snapshot = await submitGitChipCommand(
      session.extensions.extensionCommandContext(session),
      request,
    );
    this.invalidateInFlightGitSnapshot(session.state()?.workspaceRoot);
    void this.runCoalescedGitRefresh();
    return snapshot;
  }

  async checkoutGitBranch(request: CheckoutGitBranchRequest): Promise<DesktopSnapshot> {
    try {
      return await checkoutGitBranchCommand(this.workspaceGitCommandContext(), request);
    } finally {
      this.invalidateInFlightGitSnapshot(this.ctx.state()?.workspaceRoot);
    }
  }

  async mergeWorktreeToMain(): Promise<DesktopSnapshot> {
    const primaryRepoRootBefore = this.ctx.state()?.git.primaryRepoRoot;
    try {
      return await mergeWorktreeToMainCommand(this.workspaceGitCommandContext());
    } finally {
      const state = this.ctx.state();
      this.invalidateInFlightGitSnapshot(state?.workspaceRoot);
      if (primaryRepoRootBefore) {
        this.invalidateInFlightGitSnapshot(primaryRepoRootBefore);
      }
      if (state?.git.primaryRepoRoot) {
        this.invalidateInFlightGitSnapshot(state.git.primaryRepoRoot);
      }
    }
  }

  async pushGitBranch(): Promise<DesktopSnapshot> {
    try {
      return await pushGitBranchCommand(this.workspaceGitCommandContext());
    } finally {
      this.invalidateInFlightGitSnapshot(this.ctx.state()?.workspaceRoot);
    }
  }

  async refreshGitSnapshot(): Promise<DesktopSnapshot | null> {
    return refreshGitSnapshotCommand(this.workspaceGitCommandContext());
  }

  async listDreamsOverview(): Promise<DesktopDreamOverviewItem[]> {
    return listDreamsOverviewCommand(this.workspaceGitCommandContext());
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

  async readWorkspaceTextFile(relativePath: string): Promise<WorkspaceReadTextFileResult> {
    return readWorkspaceTextFileCommand(this.workspaceGitCommandContext(), relativePath);
  }

  async searchWorkspaceContent(
    request: WorkspaceContentSearchRequest,
  ): Promise<WorkspaceContentSearchResult> {
    return searchWorkspaceContentCommand(this.workspaceGitCommandContext(), request);
  }

  async writeWorkspaceTextFile(request: WriteWorkspaceTextFileRequest): Promise<void> {
    try {
      return await writeWorkspaceTextFileCommand(this.workspaceGitCommandContext(), request);
    } finally {
      this.invalidateInFlightGitSnapshot(this.ctx.state()?.workspaceRoot);
    }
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
    try {
      return await renameWorkspaceEntryCommand(
        this.workspaceGitCommandContext(),
        relativePath,
        newName,
      );
    } finally {
      this.invalidateInFlightGitSnapshot(this.ctx.state()?.workspaceRoot);
    }
  }

  async createWorkspaceEntry(
    parentDirectoryRel: string,
    name: string,
    kind: "file" | "dir",
  ): Promise<{ relativePath: string }> {
    try {
      return await createWorkspaceEntryCommand(
        this.workspaceGitCommandContext(),
        parentDirectoryRel,
        name,
        kind,
      );
    } finally {
      this.invalidateInFlightGitSnapshot(this.ctx.state()?.workspaceRoot);
    }
  }

  async moveWorkspaceEntry(
    relativePath: string,
    targetDirectoryRel: string,
  ): Promise<{ relativePath: string }> {
    try {
      return await moveWorkspaceEntryCommand(
        this.workspaceGitCommandContext(),
        relativePath,
        targetDirectoryRel,
      );
    } finally {
      this.invalidateInFlightGitSnapshot(this.ctx.state()?.workspaceRoot);
    }
  }

  async trashWorkspaceEntry(relativePath: string): Promise<void> {
    try {
      return await trashWorkspaceEntryCommand(this.workspaceGitCommandContext(), relativePath);
    } finally {
      this.invalidateInFlightGitSnapshot(this.ctx.state()?.workspaceRoot);
    }
  }

  async forceDeleteWorkspaceEntry(relativePath: string): Promise<void> {
    try {
      return await forceDeleteWorkspaceEntryCommand(
        this.workspaceGitCommandContext(),
        relativePath,
      );
    } finally {
      this.invalidateInFlightGitSnapshot(this.ctx.state()?.workspaceRoot);
    }
  }

  async readHostTextFile(absolutePath: string): Promise<WorkspaceReadTextFileResult> {
    return readHostTextFileCommand(this.workspaceGitCommandContext(), absolutePath);
  }

  async writeHostTextFile(request: WriteHostTextFileRequest): Promise<void> {
    try {
      return await writeHostTextFileCommand(this.workspaceGitCommandContext(), request);
    } finally {
      this.invalidateInFlightGitSnapshot();
    }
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

  /** A workspace's Git state with the branch and location one session selected. */
  clientGitSnapshot(bundle: SessionBundle, git: DesktopGitSnapshot): DesktopGitSnapshot {
    const selectedBranch = bundle.pendingGitBranch ?? git.branch;
    const cached = this.caches.clientSnapshots.get(bundle);
    if (
      cached &&
      cached.sourceGit === git &&
      cached.selectedBranch === selectedBranch &&
      cached.workLocation === bundle.workLocation
    ) {
      return cached.snapshot;
    }
    const snapshot: DesktopGitSnapshot = {
      ...git,
      ...(selectedBranch ? { selectedBranch } : {}),
      workLocation: bundle.workLocation,
    };
    this.caches.clientSnapshots.set(bundle, {
      sourceGit: git,
      selectedBranch,
      workLocation: bundle.workLocation,
      snapshot,
    });
    return snapshot;
  }

  workspaceContentInvalidationFor(workspaceRoot: string): WorkspaceContentInvalidation | undefined {
    return this.caches.contentInvalidations.get(normalizeWorkspaceRootKey(workspaceRoot));
  }

  private invalidateInFlightGitSnapshot(workspaceRoot?: string): void {
    if (!workspaceRoot) {
      this.caches.snapshotReads.clear();
      return;
    }
    this.caches.snapshotReads.delete(normalizeWorkspaceRootKey(path.resolve(workspaceRoot)));
  }

  private readWorkspaceGitSnapshotCoalesced(
    workspaceRoot: string,
    options?: GitSnapshotReadOptions,
  ): Promise<WorkspaceGitSnapshotRead> {
    const resolved = path.resolve(workspaceRoot);
    const key = normalizeWorkspaceRootKey(resolved);
    if (options?.forceFresh) {
      this.caches.snapshotReads.delete(key);
    } else {
      const existing = this.caches.snapshotReads.get(key);
      if (existing) {
        return existing;
      }
    }
    let workingTree: GitWorkingTreeSnapshot | undefined;
    const inFlight = readWorkspaceGitSnapshot(
      resolved,
      options?.onWorkingTree
        ? {
            onWorkingTree: (tree) => {
              workingTree = tree;
            },
          }
        : undefined,
    ).finally(() => {
      if (this.caches.snapshotReads.get(key) === inFlight) {
        this.caches.snapshotReads.delete(key);
        // A write or a newer refresh invalidates the paths along with the in-flight read.
        if (workingTree) options?.onWorkingTree?.(workingTree);
      }
    });
    this.caches.snapshotReads.set(key, inFlight);
    return inFlight;
  }

  async refreshGitState(
    options: GitSnapshotReadOptions & { resetRevision?: boolean } = {},
    scope: WorkbenchServiceContext = this.ctx,
  ): Promise<void> {
    const state = scope.state();
    if (!state) {
      return;
    }
    const { workspaceRoot } = state;
    const previousFingerprint = gitWorkingTreeFingerprint(state.git);
    const snapshot = await this.readWorkspaceGitSnapshotCoalesced(workspaceRoot, options);
    if (!options.resetRevision && workspaceGitSnapshotsEqual(state.git, snapshot)) {
      return;
    }
    state.git = applyGitRevision(snapshot, state.git.revision ?? 0, {
      reset: options.resetRevision === true,
    });
    if (gitWorkingTreeFingerprint(state.git) !== previousFingerprint) {
      this.noteWorkspaceContentInvalidation(workspaceRoot, [], "git-working-tree");
    }
  }

  private noteWorkspaceContentInvalidation(
    workspaceRoot: string,
    paths: readonly string[],
    reason: WorkspaceContentInvalidation["reason"],
  ): void {
    const key = normalizeWorkspaceRootKey(workspaceRoot);
    this.caches.contentInvalidations.set(
      key,
      nextWorkspaceContentInvalidation(this.caches.contentInvalidations.get(key), paths, reason),
    );
  }

  applyRecordedWorkspaceFileChange(change: HostRecordedFileChange, bundle: SessionBundle): void {
    if (!this.ctx.state() || this.ctx.sessionRegistry.get(bundle.id) !== bundle) {
      return;
    }
    const scope = scopeToSession(this.ctx, bundle.id);
    const { workspaceRoot } = scope.requireState();
    const relativePath = toWorkspaceRelativePosixPath(workspaceRoot, change.resolvedPath);
    this.noteWorkspaceContentInvalidation(
      workspaceRoot,
      relativePath ? [relativePath] : [],
      "agent-file-change",
    );
    this.invalidateInFlightGitSnapshot(workspaceRoot);
    void this.runCoalescedGitRefresh({}, scope)
      .catch(() => {})
      .finally(() => {
        this.ctx.runtime.emitLiveSnapshotUpdate();
      });
  }

  async runCoalescedGitRefresh(
    options: { resetRevision?: boolean } = {},
    scope: WorkbenchServiceContext = this.ctx,
  ): Promise<void> {
    const key = normalizeWorkspaceRootKey(scope.state()?.workspaceRoot ?? "");
    const running = this.caches.refreshes.get(key);
    if (running) {
      running.queued = true;
      return running.done;
    }

    const refresh = { done: Promise.resolve(), queued: false };
    refresh.done = (async () => {
      try {
        let pass = 0;
        do {
          refresh.queued = false;
          await this.refreshGitState(
            {
              ...options,
              ...(pass > 0 ? { forceFresh: true } : {}),
            },
            scope,
          );
          pass += 1;
        } while (refresh.queued);
      } finally {
        this.caches.refreshes.delete(key);
      }
    })();
    this.caches.refreshes.set(key, refresh);

    return refresh.done;
  }

  async executeWorktreeBootstrap(bundle: SessionBundle, userPrompt: string): Promise<void> {
    const workspaceRoot = resolveEffectiveWorkspaceRoot(bundle, this.ctx.requireState());
    const runtime = bundle.runtime;
    if (!runtime) {
      throw new Error(i18n.t("error.runtimeNotReady"));
    }

    const [repoRoot, worktreeContext] = await Promise.all([
      readPrimaryRepoRoot(workspaceRoot),
      this.readWorkspaceGitSnapshotCoalesced(workspaceRoot),
    ]);
    const baseBranch = bundle.pendingGitBranch ?? worktreeContext.branch;
    if (!baseBranch) {
      throw new Error(i18n.t("error.cannotDetermineBaseBranch"));
    }

    // Direct checkout skips naming. Protect the pending prompt until the daemon receives it.
    await runtime.setWorktreeStarting(true);
    try {
      const created = await createWorkspaceGitWorktree(repoRoot, baseBranch, () =>
        runtime.generateWorktreeNames({ task: userPrompt, baseBranch, repoRoot }),
      );
      this.invalidateInFlightGitSnapshot(repoRoot);
      this.invalidateInFlightGitSnapshot(workspaceRoot);
      this.invalidateInFlightGitSnapshot(created.worktreePath);

      bundle.pendingGitBranch = undefined;
      bundle.workLocation = "local";
      bundle.workspaceRoot = created.worktreePath;
      bundle.workspaceBinding = "project";
      bundle.scopedGit = undefined;

      if (bundle === this.ctx.sessionRegistry.getActive()) {
        await this.adoptWorkspaceRootForActiveBundle(created.worktreePath);
        this.ctx.dreams.startDreamCollectorIfNeeded();
      } else {
        const [git] = await Promise.all([
          this.readWorkspaceGitSnapshotCoalesced(created.worktreePath),
          this.ctx.runtime.refreshRuntimeForBundle(bundle),
        ]);
        bundle.scopedGit = applyGitRevision(git, 0, { reset: true });
        await this.ctx.runtime.loadWorkspaceMetadata({
          workspaceRoot: created.worktreePath,
          workspaceBinding: "project",
        });
        this.ctx.sessions.clearPaneSessionSliceCache();
      }
    } catch (error) {
      await runtime.setWorktreeStarting(false).catch(() => {});
      throw error;
    }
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

    this.ctx.runtime.keepWorkspaceForSessions();
    state.workspaceRoot = resolved;
    bundle.workspaceRoot = resolved;

    const gitPromise = this.readWorkspaceGitSnapshotCoalesced(resolved);
    await this.ctx.runtime.refreshHostMetadata();

    if (options?.deferHeavyWork) {
      state.git = applyGitRevision(await gitPromise, 0, { reset: true });
      await this.ctx.sessions.ensureVisiblePaneScopedGit();
      void this.ctx.runSerialized(async () => {
        await this.completeWorkspaceAdoptionFollowUp(bundle, resolved, switchingWorkspace);
      });
      return;
    }

    const [git] = await Promise.all([
      gitPromise,
      this.ctx.runtime.refreshRuntimeForBundle(bundle, { skipMetadataRefresh: true }),
    ]);
    state.git = applyGitRevision(git, 0, { reset: true });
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
    await this.ctx.runtime.refreshRuntimeForBundle(bundle, { skipMetadataRefresh: true });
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

    this.ctx.runtime.keepWorkspaceForSessions();
    state.workspaceBinding = "none";
    state.workspaceRoot = home;
    bundle.workspaceRoot = home;
    bundle.workspaceBinding = "none";
    bundle.scopedGit = undefined;

    state.config = {
      ...state.config,
      workspaceBinding: "none",
      ...(lastProjectWorkspaceRoot ? { lastProjectWorkspaceRoot } : {}),
    };

    const gitPromise = this.readWorkspaceGitSnapshotCoalesced(home);
    await Promise.all([
      saveConfig(state.config, { preserveActiveModel: true }),
      this.ctx.runtime.refreshHostMetadata(),
    ]);

    if (options?.deferHeavyWork) {
      const git = applyGitRevision(await gitPromise, 0, { reset: true });
      git.workLocation = bundle.workLocation;
      state.git = git;
      await this.ctx.sessions.ensureVisiblePaneScopedGit();
      void this.ctx.runSerialized(async () => {
        await this.completeWorkspaceAdoptionFollowUp(bundle, home, switchingWorkspace);
      });
      return;
    }

    const [rawGit] = await Promise.all([
      gitPromise,
      this.ctx.runtime.refreshRuntimeForBundle(bundle, { skipMetadataRefresh: true }),
    ]);
    const git = applyGitRevision(rawGit, 0, { reset: true });
    git.workLocation = bundle.workLocation;
    state.git = git;
    if (switchingWorkspace) {
      this.ctx.extensions.notifyWorkspaceStartup(home);
    }
    await this.ctx.sessions.ensureVisiblePaneScopedGit();
  }
}
