import { stat } from "node:fs/promises";
import path from "node:path";

import type { CommandPayloads } from "@spiritagent/api/command-payloads";
import type { HostCommandName } from "@spiritagent/api/commands";
import type {
  DesktopClientHost,
  DesktopSnapshot,
  ModelRef,
  PageDraft,
  PageState,
  PageView,
  SessionListItem,
} from "@spiritagent/api/types";
import { resolveEffectivePaneActiveModel } from "@spiritagent/sessions/host/active-model-sync";
import { isSessionNotFound } from "@spiritagent/sessions/host/daemon-sessions";
import { forkSessionBundle } from "@spiritagent/sessions/host/fork-session-host";
import { basicInfoHostFromClientHost } from "@spiritagent/sessions/host/service-utils";
import { resolvePaneModelRef } from "@spiritagent/sessions/host/model-config-access";
import { loadSessionBundleForPage } from "@spiritagent/sessions/host/session-activation";
import type { SessionBundle } from "@spiritagent/sessions/host/session-bundle";
import {
  beginSplitPaneSessionCommand,
  closeSplitPaneSessionCommand,
  registerVisiblePaneSessions,
} from "@spiritagent/sessions/host/session-split";
import { isEphemeralDebugSessionId } from "@spiritagent/sessions/host/sessions";
import {
  beginSideChatPaneSessionCommand,
  forkSessionIntoSideChatCommand,
  type SideChatSessionHostContext,
} from "@spiritagent/sessions/host/side-chat-session-host";
import {
  loadConfig,
  resolveDesktopHomeDirectory,
  saveConfig,
  saveDefaultModel,
} from "@spiritagent/sessions/host/storage";
import { readPrimaryRepoRoot } from "@spiritagent/workspace/git";

import type { BootstrapController } from "./bootstrap-controller.js";
import type { SnapshotBuild, WorkbenchServiceContext } from "./service-context.js";
import {
  sameWorkspace,
  scopeToSession,
  sessionHostState,
  sessionWorkspace,
  type SessionWorkspace,
} from "./session-scope.js";
import type { SessionsController } from "./sessions-controller.js";

export interface PageFrame {
  snapshot: DesktopSnapshot;
  revision: number;
  view: PageView;
}

export interface PageListener {
  send(frame: PageFrame): void;
  /** Ends the page's stream; the page connects again. */
  close(): void;
}

export interface PageCommandResult {
  result: unknown;
  /** What the page shows after the command. */
  view: PageView;
}

interface OpenPage {
  state: PageState;
  readonly listener: PageListener;
  /** Sessions the page shows that were loaded; undefined while its view is being loaded. */
  loaded?: readonly string[];
}

/** Outcome of a command the page handles itself; without a result it answers with a snapshot. */
interface PageMove {
  view: PageView;
  result?: unknown;
}

type RunCommand = (sessionId: string, payload: unknown) => Promise<unknown>;

type PageCommands = {
  [Command in HostCommandName]?: (
    payload: CommandPayloads[Command],
    page: PageState,
    run: RunCommand,
  ) => Promise<PageMove>;
};

/** Commands that still make sense when another page deleted the page's session. */
const COMMANDS_AFTER_DELETE: ReadonlySet<HostCommandName> = new Set([
  "poll",
  "listSessions",
  "resetSession",
  "deleteSession",
]);

function viewedIds(view: PageView): string[] {
  return [...new Set([view.sessionId, ...view.paneSessionIds])].filter(Boolean);
}

async function isDirectory(directory: string): Promise<boolean> {
  return stat(directory).then(
    (info) => info.isDirectory(),
    () => false,
  );
}

function showSession(view: PageView, sessionId: string): PageView {
  return sessionId === view.sessionId ? view : { sessionId, paneSessionIds: view.paneSessionIds };
}

function isSnapshot(value: unknown): value is DesktopSnapshot {
  return (
    typeof value === "object" &&
    value !== null &&
    "snapshotEpoch" in value &&
    "conversation" in value
  );
}

/**
 * Browser pages. All pages share the loaded sessions, but each owns what it shows: a page sends
 * its view with every request, commands act on that view, and the page alone receives the
 * snapshots of it. Nothing here touches the host's foreground session.
 */
export class PagesController {
  private readonly pages = new Set<OpenPage>();
  /** Session each page shows by tool-tab owner, ordered by last use. */
  private readonly windows = new Map<string, string>();

  constructor(
    private readonly ctx: WorkbenchServiceContext,
    private readonly controllers: {
      bootstrap: BootstrapController;
      sessions: SessionsController;
    },
  ) {}

  *viewedSessionIds(): Iterable<string> {
    for (const { state } of this.pages) {
      yield* viewedIds(state.view);
    }
  }

  sessionIdForWindow(windowId: string): string | undefined {
    return this.windows.get(windowId);
  }

  latestWindowId(): string | undefined {
    return [...this.windows.keys()].at(-1);
  }

  /** Streams the page's snapshots until the returned function is called. */
  async open(state: PageState, listener: PageListener): Promise<() => void> {
    const page: OpenPage = { state, listener };
    this.pages.add(page);
    const close = () => {
      this.pages.delete(page);
      this.forgetWindowIfClosed(page.state.windowId);
      this.controllers.sessions.protectViewedSessions();
    };
    try {
      await this.show(page, state);
    } catch (error) {
      close();
      throw error;
    }
    return close;
  }

  /** Applies a view the page chose. */
  async sync(state: PageState): Promise<void> {
    await Promise.all(
      [...this.pages]
        .filter(
          (page) => page.state.pageId === state.pageId && page.state.revision < state.revision,
        )
        .map((page) =>
          this.show(page, state).catch((error: unknown) => {
            // Without this view the page would get no more updates; it connects again instead.
            if (page.state === state) page.listener.close();
            throw error;
          }),
        ),
    );
  }

  emit(): void {
    let build: SnapshotBuild | undefined;
    const snapshots = new Map<string, DesktopSnapshot>();
    for (const page of this.pages) {
      if (!page.loaded) {
        continue;
      }
      if (page.loaded.some((sessionId) => !this.ctx.sessionRegistry.get(sessionId))) {
        // Shown sessions are never unloaded, so this one was deleted.
        void this.show(page, page.state).catch((error: unknown) => {
          console.warn("[pages] failed to reload what a page shows", error);
          page.listener.close();
        });
        continue;
      }
      const { view, revision } = page.state;
      const key = JSON.stringify(view);
      let snapshot = snapshots.get(key);
      if (!snapshot) {
        build ??= this.ctx.runtime.beginSnapshotBuild();
        snapshot = this.snapshotOf(view, build);
        snapshots.set(key, snapshot);
      }
      page.listener.send({ snapshot, revision, view });
    }
  }

  async invoke(
    state: PageState,
    command: HostCommandName,
    payload: unknown,
    run: RunCommand,
  ): Promise<PageCommandResult> {
    this.windows.delete(state.windowId);
    this.windows.set(state.windowId, state.view.sessionId);
    try {
      return await this.invokeOnView(state, command, payload, run);
    } finally {
      this.forgetWindowIfClosed(state.windowId);
    }
  }

  private forgetWindowIfClosed(windowId: string): void {
    if (![...this.pages].some(({ state }) => state.windowId === windowId)) {
      this.windows.delete(windowId);
    }
  }

  private async invokeOnView(
    state: PageState,
    command: HostCommandName,
    payload: unknown,
    run: RunCommand,
  ): Promise<PageCommandResult> {
    let { view } = state;
    // These two choose what to load themselves.
    if (command !== "bootstrap" && command !== "openSession" && view.sessionId) {
      if (viewedIds(view).some((sessionId) => !this.ctx.sessionRegistry.get(sessionId))) {
        view = await this.load(state);
        if (view.sessionId !== state.view.sessionId && !COMMANDS_AFTER_DELETE.has(command)) {
          throw new Error("Session not found.");
        }
      }
    }
    const move = this.commands[command] as
      | ((payload: unknown, page: PageState, run: RunCommand) => Promise<PageMove>)
      | undefined;
    if (move) {
      const moved = await move(payload, { ...state, view }, run);
      this.windows.set(state.windowId, moved.view.sessionId);
      this.ctx.runtime.requestThrottledLiveSnapshotEmit();
      return { view: moved.view, result: moved.result ?? this.snapshotOf(moved.view) };
    }

    const result = await run(
      view.sessionId,
      payload && typeof payload === "object" && "windowId" in payload
        ? { ...payload, windowId: state.windowId }
        : payload,
    );
    if (command === "listSessions") {
      const items = (result as SessionListItem[]).map(({ isActive: _isActive, ...item }) =>
        item.sessionId === view.sessionId ? { ...item, isActive: true } : item,
      );
      return { view, result: items };
    }

    // Commands answer with the host's own snapshot; the page gets the one of its view.
    const nested =
      typeof result === "object" && result !== null && "snapshot" in result
        ? result.snapshot
        : undefined;
    if (!view.sessionId || !(isSnapshot(result) || isSnapshot(nested))) {
      return { view, result };
    }
    if (!this.ctx.sessionRegistry.get(view.sessionId)) {
      view = await this.load({ ...state, view });
    }
    if (command !== "poll") {
      this.ctx.runtime.requestThrottledLiveSnapshotEmit();
    }
    const snapshot = this.snapshotOf(view);
    return { view, result: isSnapshot(result) ? snapshot : { ...(result as object), snapshot } };
  }

  private readonly commands: PageCommands = {
    bootstrap: async (payload, page) => {
      const request = payload?.request;
      let { view } = page;
      const result = await this.controllers.bootstrap.bootstrapPage(request, async () => {
        const requested = request?.workspaceRoot?.trim() || request?.workspaceBinding;
        if (requested || !view.sessionId) {
          const workspace: SessionWorkspace =
            request?.workspaceBinding === "none"
              ? { workspaceRoot: resolveDesktopHomeDirectory(), workspaceBinding: "none" }
              : request?.workspaceRoot?.trim()
                ? {
                    workspaceRoot: path.resolve(request.workspaceRoot.trim()),
                    workspaceBinding: "project",
                  }
                : this.savedWorkspace();
          if (requested) {
            await this.rememberWorkspace(workspace);
          }
          const draft = await this.beginDraft(page, workspace, request?.clientHost);
          view = showSession(view, draft.id);
        } else {
          view = await this.loadSerialized(page);
        }
        return () => this.snapshotOf(view);
      });
      return { view, result };
    },

    openSession: async ({ sessionId, clientHost }, page) => {
      await this.ctx.runSerialized(async () => {
        const bundle = await this.loadBundle(sessionId);
        const basicInfoHost = basicInfoHostFromClientHost(clientHost);
        if (basicInfoHost) bundle.basicInfoHost = basicInfoHost;
        await this.prepare(bundle, { fresh: true });
      });
      return { view: { sessionId, paneSessionIds: page.view.paneSessionIds } };
    },

    resetSession: async (payload, page) => {
      const draft = await this.ctx.runSerialized(async () => {
        await this.ctx.ensureInitialized(undefined, { fastPath: true });
        return this.beginDraft(page, this.pageWorkspace(page.view), payload?.clientHost);
      });
      return { view: showSession(page.view, draft.id) };
    },

    forkSession: async ({ request }, page) => {
      const fork = await this.ctx.runSerialized(async () => {
        const source = await this.loadBundle(request.sessionId?.trim() || page.view.sessionId);
        const bundle = await forkSessionBundle(
          this.controllers.sessions.backgroundActivationContext(),
          source,
          request,
        );
        await this.prepare(bundle, { fresh: true });
        return bundle;
      });
      this.ctx.runtime.notifySessionListUpdated();
      return { view: showSession(page.view, fork.id) };
    },

    deleteSession: async (payload, page) => {
      const sessionId = payload.sessionId.trim();
      const workspace = this.pageWorkspace(page.view);
      await this.controllers.sessions.deleteSession(sessionId);
      return { view: await this.leaveSession(page, sessionId, workspace) };
    },

    focusPaneSession: async ({ request }, page) => {
      const sessionId = request.sessionId.trim();
      await this.ctx.runSerialized(async () => {
        await this.prepare(await this.loadBundle(sessionId));
      });
      return { view: showSession(page.view, sessionId) };
    },

    setVisiblePaneSessions: async ({ request }, page) => ({
      view: await this.load({
        ...page,
        view: { ...page.view, paneSessionIds: [...new Set(request.sessionIds)] },
      }),
    }),

    syncSplitPaneSessions: async ({ request }, page) => ({
      view: await this.load({
        ...page,
        view: showSession(
          { ...page.view, paneSessionIds: [...new Set(request.sessionIds)] },
          request.focusSessionId?.trim() || page.view.sessionId,
        ),
      }),
    }),

    closeSplitPaneSession: async ({ request }, page) => {
      const sessionId = request.sessionId.trim();
      const workspace = this.pageWorkspace(page.view);
      await closeSplitPaneSessionCommand(this.splitContext(page.view).ctx, request);
      return { view: await this.leaveSession(page, sessionId, workspace) };
    },

    beginSplitPaneSession: async ({ request }, page) => {
      const { ctx, view } = this.splitContext(page.view);
      const { sessionId } = await beginSplitPaneSessionCommand(ctx, request);
      return {
        view: view(),
        result: request.deferSnapshot
          ? { sessionId }
          : { sessionId, snapshot: this.snapshotOf(view()) },
      };
    },

    beginSideChatPaneSession: async ({ request }, page) => ({
      view: page.view,
      result: await beginSideChatPaneSessionCommand(this.splitContext(page.view).ctx, request),
    }),

    forkSessionIntoSideChat: async ({ request }, page) => {
      await forkSessionIntoSideChatCommand(this.splitContext(page.view).ctx, request);
      return { view: page.view };
    },

    switchPaneWorkspace: async ({ request }, page) => {
      await this.controllers.sessions.switchPaneWorkspace(request);
      await this.ctx.runSerialized(async () => {
        const bundle = await this.loadBundle(request.sessionId.trim());
        await this.rememberWorkspace(sessionWorkspace(bundle, this.ctx.requireState()));
        await this.prepare(bundle, { fresh: true });
      });
      return { view: page.view };
    },

    switchPaneModel: async ({ request }, page) => {
      const { sessionId, modelRef } = request;
      await this.selectModel(sessionId, modelRef, sessionId === page.view.sessionId);
      return { view: page.view };
    },

    updateConfig: async ({ request }, page, run) => {
      const { activeModel, ...settings } = request;
      const selected = activeModel?.name.trim() ? activeModel : undefined;
      if (selected) {
        await this.selectModel(page.view.sessionId, selected, true);
      }
      await run(page.view.sessionId, { request: selected ? settings : request });
      return { view: page.view };
    },

    setSubagentViewerTarget: async ({ parentToolCallId }, page) => {
      const { subagentToolCallId: _previous, ...view } = page.view;
      const toolCallId = parentToolCallId?.trim();
      if (!toolCallId) {
        return { view };
      }
      const bundle = await this.ctx.runSerialized(() => this.loadBundle(view.sessionId));
      await this.ctx.runtime.prepareSubagentViewer(bundle, toolCallId);
      return { view: { ...view, subagentToolCallId: toolCallId } };
    },
  };

  /** Loads a view for a page and sends its first snapshot. */
  private async show(page: OpenPage, state: PageState): Promise<void> {
    page.state = state;
    page.loaded = undefined;
    this.windows.set(state.windowId, state.view.sessionId);
    this.controllers.sessions.protectViewedSessions();
    const view = await this.load(state);
    // The page moved on, or closed, while its view was loading.
    if (page.state !== state || !this.pages.has(page)) {
      return;
    }
    page.state = { ...state, view };
    page.loaded = viewedIds(view).filter((id) => this.ctx.sessionRegistry.get(id));
    this.windows.set(state.windowId, view.sessionId);
    this.controllers.sessions.protectViewedSessions();
    page.listener.send({ snapshot: this.snapshotOf(view), revision: state.revision, view });
  }

  /** Loads the sessions of a view. A session that no longer exists gives way to an empty one. */
  private async load(state: PageState): Promise<PageView> {
    const loaded = await this.ctx.runSerialized(() => this.loadSerialized(state));
    const toolCallId = loaded.subagentToolCallId;
    const bundle = toolCallId ? this.ctx.sessionRegistry.get(loaded.sessionId) : undefined;
    if (!toolCallId || !bundle) {
      return loaded;
    }
    try {
      await this.ctx.runtime.prepareSubagentViewer(bundle, toolCallId);
      return loaded;
    } catch {
      return { sessionId: loaded.sessionId, paneSessionIds: loaded.paneSessionIds };
    }
  }

  private async loadSerialized({ view, draft }: PageState): Promise<PageView> {
    await this.ctx.ensureInitialized(undefined, { fastPath: true });
    const registry = this.ctx.sessionRegistry;
    const wasLoaded = registry.get(view.sessionId) !== undefined;
    const isDeleted = registry.isDeleted(view.sessionId);
    const otherPanes = view.paneSessionIds.filter(
      (id) => id !== view.sessionId && !registry.isDeleted(id),
    );
    if (otherPanes.length > 0) {
      await registerVisiblePaneSessions(this.splitContext(view, draft).ctx, otherPanes);
    }
    let bundle: SessionBundle | undefined;
    try {
      bundle = view.sessionId && !isDeleted ? await this.loadBundle(view.sessionId) : undefined;
    } catch (error) {
      if (!isSessionNotFound(error) && !isEphemeralDebugSessionId(view.sessionId)) {
        throw error;
      }
    }
    if (!bundle && !isDeleted && draft && (await isDirectory(draft.workspaceRoot))) {
      bundle = registry.beginPageDraft(draft.workspaceRoot, undefined, view.sessionId);
      bundle.workspaceBinding = draft.workspaceBinding;
      await this.ctx.runtime.prepareNewSessionBundle(bundle);
    }
    if (!wasLoaded && draft && bundle?.draft) {
      bundle.activeModel = draft.activeModel;
      bundle.approvalLevel = draft.approvalLevel;
      bundle.workLocation = draft.workLocation;
      bundle.pendingGitBranch = draft.gitBranch;
    }
    bundle ??= otherPanes.map((id) => registry.get(id)).find((pane) => pane);
    bundle ??= await this.beginDraft(undefined, this.savedWorkspace());
    const { id } = bundle;
    const paneSessionIds = view.paneSessionIds.filter(
      (pane) => pane === id || otherPanes.includes(pane),
    );
    const shown = new Set([bundle, ...paneSessionIds.flatMap((pane) => registry.get(pane) ?? [])]);
    await Promise.all([...shown].map((entry) => this.prepare(entry)));
    return showSession({ ...view, paneSessionIds }, id);
  }

  private async loadBundle(sessionId: string): Promise<SessionBundle> {
    await this.ctx.ensureInitialized(undefined, { fastPath: true });
    return loadSessionBundleForPage(
      this.controllers.sessions.backgroundActivationContext(),
      sessionId,
    );
  }

  /** Loads what a snapshot shows besides the conversation. */
  private async prepare(bundle: SessionBundle, options: { fresh?: boolean } = {}): Promise<void> {
    const host = this.ctx.requireState();
    if (!resolvePaneModelRef(host.config, bundle.activeModel)) {
      const isForeground = bundle.id === this.ctx.sessionRegistry.activeSessionId();
      const { activeModel } = isForeground ? host.config : await loadConfig();
      bundle.activeModel = { ...activeModel };
    }
    const workspace = sessionWorkspace(bundle, host);
    if (sameWorkspace(workspace, host)) {
      bundle.scopedGit = undefined;
      if (options.fresh) {
        await Promise.all([
          this.ctx.runtime.refreshHostMetadata(),
          this.ctx.gitWorkspace.refreshGitState({ forceFresh: true }),
        ]);
      }
    } else {
      await Promise.all([
        ...(options.fresh || !this.ctx.runtime.hasWorkspaceMetadata(workspace)
          ? [this.ctx.runtime.loadWorkspaceMetadata(workspace)]
          : []),
        ...(options.fresh || !bundle.scopedGit
          ? [this.ctx.gitWorkspace.refreshGitState({}, scopeToSession(this.ctx, bundle.id))]
          : []),
      ]);
    }
    await this.ctx.runtime.refreshTodoSnapshotForBundle(bundle);
  }

  /** A new empty session that takes the page's current model; `page` is absent for repairs. */
  private async beginDraft(
    page: PageState | undefined,
    workspace: SessionWorkspace,
    clientHost?: DesktopClientHost,
  ): Promise<SessionBundle> {
    const current = page && this.ctx.sessionRegistry.get(page.view.sessionId);
    const isShared = [...this.pages].some(
      ({ state }) =>
        state.pageId !== page?.pageId && viewedIds(state.view).includes(current?.id ?? ""),
    );
    const activeModel =
      current && resolveEffectivePaneActiveModel(current, this.ctx.requireState());
    const basicInfoHost = basicInfoHostFromClientHost(clientHost) ?? current?.basicInfoHost;
    const draft = this.ctx.sessionRegistry.beginPageDraft(
      workspace.workspaceRoot,
      // A session the daemon already has keeps its project and approval level there.
      isShared || current?.storedInDaemon ? undefined : current,
    );
    draft.workspaceBinding = workspace.workspaceBinding;
    draft.scopedGit = undefined;
    draft.activeModel = activeModel;
    if (basicInfoHost) draft.basicInfoHost = basicInfoHost;
    await this.ctx.runtime.prepareNewSessionBundle(draft);
    await this.prepare(draft, { fresh: true });
    return draft;
  }

  /** The view after a session is gone from it. */
  private async leaveSession(
    page: PageState,
    sessionId: string,
    workspace: SessionWorkspace,
  ): Promise<PageView> {
    const view: PageView = {
      ...page.view,
      paneSessionIds: page.view.paneSessionIds.filter((id) => id !== sessionId),
    };
    if (view.sessionId !== sessionId) {
      return view;
    }
    const [successor] = view.paneSessionIds;
    if (successor) {
      return this.load({ ...page, view: showSession(view, successor) });
    }
    const draft = await this.ctx.runSerialized(() => this.beginDraft(page, workspace));
    return showSession(view, draft.id);
  }

  /** The model of the thread a page shows also becomes the default of new pages. */
  private async selectModel(
    sessionId: string,
    modelRef: ModelRef,
    asDefault: boolean,
  ): Promise<void> {
    await this.controllers.sessions.switchPaneModel({ sessionId, modelRef });
    // The host's own config keeps the model of the foreground thread.
    if (asDefault) await saveDefaultModel(modelRef);
  }

  /** Split-pane commands on a page's panes; `view` tells which panes they left. */
  private splitContext(
    view: PageView,
    draft?: PageDraft,
  ): {
    ctx: SideChatSessionHostContext;
    view: () => PageView;
  } {
    let paneSessionIds: readonly string[] = view.paneSessionIds;
    const current = this.ctx.sessionRegistry.get(view.sessionId);
    return {
      ctx: this.controllers.sessions.pageSplitContext(
        () => {
          const host = this.ctx.requireState();
          if (current) return sessionHostState(this.ctx, host, current);
          return draft ? { ...host, ...draft } : host;
        },
        {
          get: () => paneSessionIds,
          set: (next) => {
            paneSessionIds = next;
          },
        },
      ),
      view: () => ({ ...view, paneSessionIds: [...paneSessionIds] }),
    };
  }

  private snapshotOf(view: PageView, build?: SnapshotBuild): DesktopSnapshot {
    const bundle = this.ctx.sessionRegistry.get(view.sessionId);
    if (!bundle) {
      throw new Error("Session not found.");
    }
    return this.ctx.runtime.buildViewSnapshot(
      {
        bundle,
        paneSessionIds: view.paneSessionIds,
        isPage: true,
        ...(view.subagentToolCallId ? { subagentToolCallId: view.subagentToolCallId } : {}),
      },
      build,
    );
  }

  private pageWorkspace(view: PageView): SessionWorkspace {
    const bundle = this.ctx.sessionRegistry.get(view.sessionId);
    return bundle ? sessionWorkspace(bundle, this.ctx.requireState()) : this.savedWorkspace();
  }

  /** The workspace chosen last, on any page or in the desktop app. */
  private savedWorkspace(): SessionWorkspace {
    const { config, workspaceRoot } = this.ctx.requireState();
    if (config.workspaceBinding === "none") {
      return { workspaceRoot: resolveDesktopHomeDirectory(), workspaceBinding: "none" };
    }
    return {
      workspaceRoot:
        config.lastProjectWorkspaceRoot ?? config.recentWorkspaces?.[0] ?? workspaceRoot,
      workspaceBinding: "project",
    };
  }

  private async rememberWorkspace(workspace: SessionWorkspace): Promise<void> {
    const state = this.ctx.requireState();
    const isProject = workspace.workspaceBinding === "project";
    if (isProject) {
      const repoRoot = await readPrimaryRepoRoot(workspace.workspaceRoot).catch(() => undefined);
      state.availableWorkspaces = await this.ctx.gitWorkspace.rememberWorkspaceInDaemon(
        repoRoot ?? workspace.workspaceRoot,
      );
    }
    await this.ctx.runtime.reloadConfig();
    state.config = {
      ...state.config,
      workspaceBinding: workspace.workspaceBinding,
      ...(isProject ? { lastProjectWorkspaceRoot: workspace.workspaceRoot } : {}),
    };
    await saveConfig(state.config, { preserveActiveModel: true });
  }
}
