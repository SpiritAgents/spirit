import { toast } from "sonner";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MutableRefObject,
  type SetStateAction,
} from "react";

import { getElectronShellBridge } from "@/adapters/electron";
import { useWorkspaceToolsChromeActions } from "@/contexts/workspace-tools-chrome-context";
import { useRecentFilePool } from "@/hooks/useRecentFilePool";
import type { DesktopRuntime } from "@/hooks/useDesktopRuntime";
import { readWorkspaceToolsWidthRatio } from "@/lib/layout-prefs";
import {
  buildRestoredMcpAppFullscreenTabs,
  setActiveMcpAppFullscreenTabId,
} from "@/lib/mcp-apps/window-state";
import {
  closeWorkspaceToolTab,
  createInitialWorkspaceToolsState,
  createMcpAppWorkspaceToolTab,
  defaultActiveWorkspaceToolTabId,
  findWorkspaceToolTab,
  isWorkspaceToolTabKind,
  isWorkspaceToolTabVisibleInContext,
  type WorkspaceMcpAppToolTab,
  type WorkspaceToolTab,
} from "@/lib/workspace-tool-tabs";
import {
  buildOpenEditorFileInNewTabNavigation,
  buildOpenEditorFileNavigation,
  findFilesTabWithWorkspacePath,
  resolveWorkspaceFilesTab,
  type EditorFileTarget,
  type EditorFileRevealLocation,
  type WorkspaceEditorViewMode,
} from "@/lib/workspace-editor-navigation";

import { resolveWorkspaceGitTab } from "@/lib/workspace-git-navigation";
import { openWorkspaceUrlWithFallback } from "@/lib/workspace-url-navigation";
import type {
  DesktopSnapshot,
  DesktopWorkspaceToolsSnapshot,
  DesktopWorkspaceToolTab,
} from "@spiritagent/api/types";

export type UseWorkspaceToolsControllerOptions = {
  runtime: DesktopRuntime;
  snapshot: DesktopSnapshot | null;
  activeSessionId: string | null;
  onEnsureConversationSurface?: () => void;
  shellUnderlayHiddenRef?: MutableRefObject<boolean>;
};

function tabSignature(tabs: DesktopWorkspaceToolTab[], activeTabId: string): string {
  // HTTP decoding can rebuild a tab's fields in a different order from the renderer.
  const ordered = tabs.map((tab) =>
    Object.fromEntries(Object.entries(tab).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))),
  );
  return JSON.stringify({ tabs: ordered, activeTabId });
}

export function useWorkspaceToolsController({
  runtime,
  snapshot,
  onEnsureConversationSurface,
  shellUnderlayHiddenRef,
}: UseWorkspaceToolsControllerOptions) {
  const { setOpen: setWorkspaceToolsOpen, enterFullScreen: enterWorkspaceToolsFullScreen } =
    useWorkspaceToolsChromeActions();
  const [initialWorkspaceTools] = useState(() => {
    const base = createInitialWorkspaceToolsState();
    const restored = buildRestoredMcpAppFullscreenTabs();
    return {
      tabs: [...base.tabs, ...restored.tabs],
      activeTabId: restored.activeTabId ?? base.activeTabId,
    };
  });
  const [{ tabs: workspaceToolTabs, base }, setTabState] = useState<{
    tabs: WorkspaceToolTab[];
    base: symbol | null;
  }>(() => ({
    tabs: initialWorkspaceTools.tabs,
    base: null,
  }));
  const setWorkspaceToolTabs = useCallback(
    (update: SetStateAction<WorkspaceToolTab[]>) => {
      setTabState((current) => {
        // A replacement computed from a previous render cannot overwrite a host
        // snapshot that React has queued but has not committed yet.
        if (typeof update !== "function" && base !== current.base) return current;
        const tabs = typeof update === "function" ? update(current.tabs) : update;
        return tabs === current.tabs ? current : { ...current, tabs };
      });
    },
    [base],
  );
  const [activeWorkspaceToolTabId, setActiveWorkspaceToolTabId] = useState(
    () => initialWorkspaceTools.activeTabId,
  );
  const activeWorkspaceToolTabIdRef = useRef(activeWorkspaceToolTabId);
  const workspaceToolTabsRef = useRef(workspaceToolTabs);
  useLayoutEffect(() => {
    activeWorkspaceToolTabIdRef.current = activeWorkspaceToolTabId;
    workspaceToolTabsRef.current = workspaceToolTabs;
    setActiveMcpAppFullscreenTabId(
      activeWorkspaceToolTabId.startsWith("mcp-app:") ? activeWorkspaceToolTabId : null,
    );
  }, [activeWorkspaceToolTabId, workspaceToolTabs]);
  const syncRef = useRef<{
    base: symbol;
    revision: number;
    signature: string;
    pending: Promise<void> | null;
  } | null>(null);
  const browserTabEnabled = runtime.hostKind === "electron";
  const runtimeApiReady = runtime.apiReady;
  const runtimeHostKind = runtime.hostKind;
  const webHostAuthRequired = runtime.webHostAuthRequired;
  const snapshotReady = snapshot != null;
  const fetchWorkspaceToolTabs = runtime.getWorkspaceToolTabs;
  const subscribeWorkspaceToolTabsUpdates = runtime.subscribeWorkspaceToolTabsUpdates;
  const persistWorkspaceToolTabs = runtime.syncWorkspaceToolTabs;
  const openExternalUrl = runtime.openExternalUrl;

  const [workspaceFileRevealNonce, setWorkspaceFileRevealNonce] = useState(0);
  const [workspaceFileRevealTargetId, setWorkspaceFileRevealTargetId] = useState<string | null>(
    null,
  );
  const [workspaceFileRevealPath, setWorkspaceFileRevealPath] = useState("");
  const [workspaceFileRevealAbsolutePath, setWorkspaceFileRevealAbsolutePath] = useState("");
  const [workspaceFileRevealScope, setWorkspaceFileRevealScope] =
    useState<EditorFileTarget["scope"]>("workspace");
  const [workspaceFileRevealViewMode, setWorkspaceFileRevealViewMode] =
    useState<WorkspaceEditorViewMode>("edit");
  const [workspaceFileRevealDirectoryOnly, setWorkspaceFileRevealDirectoryOnly] = useState(false);
  const [workspaceFileRevealLocation, setWorkspaceFileRevealLocation] =
    useState<EditorFileRevealLocation | null>(null);
  const [workspaceToolsWidthRatio, setWorkspaceToolsWidthRatio] = useState(
    readWorkspaceToolsWidthRatio,
  );

  const recentFilePool = useRecentFilePool({
    workspaceRoot: snapshot?.workspaceRoot ?? "",
    statHostTextFile: runtime.statHostTextFile,
  });
  const recordOpenedFile = recentFilePool.recordOpenedFile;

  const revealEditorFile = useCallback(
    (navigation: ReturnType<typeof buildOpenEditorFileNavigation>) => {
      const target = navigation.reveal;
      recordOpenedFile(target);
      setWorkspaceToolsOpen(true);
      setWorkspaceToolTabs(navigation.tabs);
      setActiveWorkspaceToolTabId(navigation.activeTabId);
      setWorkspaceFileRevealTargetId(navigation.filesTabId);
      setWorkspaceFileRevealScope(target.scope);
      setWorkspaceFileRevealViewMode(target.viewMode);
      setWorkspaceFileRevealDirectoryOnly(false);
      setWorkspaceFileRevealLocation(target.reveal ?? null);
      if (target.scope === "workspace") {
        setWorkspaceFileRevealPath(target.relativePath);
        setWorkspaceFileRevealAbsolutePath("");
      } else {
        setWorkspaceFileRevealPath("");
        setWorkspaceFileRevealAbsolutePath(target.absolutePath);
      }
      setWorkspaceFileRevealNonce((value) => value + 1);
    },
    [recordOpenedFile, setWorkspaceToolTabs, setWorkspaceToolsOpen],
  );

  const openEditorFile = useCallback(
    (target: EditorFileTarget) => {
      revealEditorFile(
        buildOpenEditorFileNavigation({
          tabs: workspaceToolTabsRef.current,
          activeTabId: activeWorkspaceToolTabIdRef.current,
          target,
        }),
      );
    },
    [revealEditorFile],
  );

  const openWorkspaceFile = useCallback(
    (
      relativePath: string,
      options?: {
        viewMode?: WorkspaceEditorViewMode;
        reveal?: EditorFileRevealLocation;
      },
    ) => {
      const target: EditorFileTarget = {
        scope: "workspace",
        relativePath,
        viewMode: options?.viewMode ?? "edit",
        reveal: options?.reveal,
      };
      const tabs = workspaceToolTabsRef.current;
      const existingTabId = findFilesTabWithWorkspacePath(tabs, relativePath);
      if (existingTabId) {
        revealEditorFile({
          tabs: [...tabs],
          activeTabId: existingTabId,
          filesTabId: existingTabId,
          reveal: target,
        });
        return;
      }
      openEditorFile(target);
    },
    [openEditorFile, revealEditorFile],
  );

  const openWorkspaceFileInNewTab = useCallback(
    (
      relativePath: string,
      options?: {
        viewMode?: WorkspaceEditorViewMode;
        reveal?: EditorFileRevealLocation;
      },
    ) => {
      revealEditorFile(
        buildOpenEditorFileInNewTabNavigation({
          tabs: workspaceToolTabsRef.current,
          activeTabId: activeWorkspaceToolTabIdRef.current,
          target: {
            scope: "workspace",
            relativePath,
            viewMode: options?.viewMode ?? "edit",
            reveal: options?.reveal,
          },
        }),
      );
    },
    [revealEditorFile],
  );

  const revealWorkspaceDirectory = useCallback(
    (relativePath: string) => {
      const navigation = resolveWorkspaceFilesTab(
        workspaceToolTabsRef.current,
        activeWorkspaceToolTabIdRef.current,
      );
      setWorkspaceToolsOpen(true);
      setWorkspaceToolTabs(navigation.tabs);
      setActiveWorkspaceToolTabId(navigation.activeTabId);
      setWorkspaceFileRevealTargetId(navigation.filesTabId);
      setWorkspaceFileRevealScope("workspace");
      setWorkspaceFileRevealDirectoryOnly(true);
      setWorkspaceFileRevealPath(relativePath.replace(/\/+$/u, ""));
      setWorkspaceFileRevealAbsolutePath("");
      setWorkspaceFileRevealNonce((value) => value + 1);
    },
    [setWorkspaceToolTabs, setWorkspaceToolsOpen],
  );

  const openGitTab = useCallback(
    (preferTabId?: string) => {
      if (preferTabId) {
        const tab = findWorkspaceToolTab(workspaceToolTabsRef.current, preferTabId);
        if (isWorkspaceToolTabKind(tab, "git")) {
          setWorkspaceToolsOpen(true);
          setActiveWorkspaceToolTabId(preferTabId);
          return;
        }
      }
      const navigation = resolveWorkspaceGitTab(
        workspaceToolTabsRef.current,
        activeWorkspaceToolTabIdRef.current,
      );
      setWorkspaceToolsOpen(true);
      setWorkspaceToolTabs(navigation.tabs);
      setActiveWorkspaceToolTabId(navigation.activeTabId);
    },
    [setWorkspaceToolTabs, setWorkspaceToolsOpen],
  );

  const focusWorkspaceToolTab = useCallback(
    (tabId: string) => {
      const tab = findWorkspaceToolTab(workspaceToolTabsRef.current, tabId);
      if (!tab) {
        return false;
      }
      setWorkspaceToolsOpen(true);
      setActiveWorkspaceToolTabId(tabId);
      return true;
    },
    [setWorkspaceToolsOpen],
  );

  const openWorkspaceFileOnTab = useCallback(
    (
      tabId: string,
      relativePath: string,
      options?: {
        viewMode?: WorkspaceEditorViewMode;
        reveal?: EditorFileRevealLocation;
      },
    ) => {
      const tab = findWorkspaceToolTab(workspaceToolTabsRef.current, tabId);
      if (!isWorkspaceToolTabKind(tab, "files")) {
        openWorkspaceFile(relativePath, options);
        return;
      }
      revealEditorFile({
        tabs: [...workspaceToolTabsRef.current],
        activeTabId: tabId,
        filesTabId: tabId,
        reveal: {
          scope: "workspace",
          relativePath,
          viewMode: options?.viewMode ?? "edit",
          reveal: options?.reveal,
        },
      });
    },
    [openWorkspaceFile, revealEditorFile],
  );

  const revealWorkspaceDirectoryOnTab = useCallback(
    (tabId: string, relativePath: string) => {
      const tab = findWorkspaceToolTab(workspaceToolTabsRef.current, tabId);
      if (!isWorkspaceToolTabKind(tab, "files")) {
        revealWorkspaceDirectory(relativePath);
        return;
      }
      setWorkspaceToolsOpen(true);
      setActiveWorkspaceToolTabId(tabId);
      setWorkspaceFileRevealTargetId(tabId);
      setWorkspaceFileRevealScope("workspace");
      setWorkspaceFileRevealDirectoryOnly(true);
      setWorkspaceFileRevealPath(relativePath.replace(/\/+$/u, ""));
      setWorkspaceFileRevealAbsolutePath("");
      setWorkspaceFileRevealNonce((value) => value + 1);
    },
    [revealWorkspaceDirectory, setWorkspaceToolsOpen],
  );

  const openExtensionLink = runtime.openExtensionLink;
  const openWorkspaceUrl = useCallback(
    (url: string, sourceTabId?: string) => {
      void openWorkspaceUrlWithFallback(
        url,
        {
          openExtensionLink,
          openExternalUrl,
          isShellUnderlayHidden: () => shellUnderlayHiddenRef?.current === true,
          onRevealWorkspaceTools: () => {
            onEnsureConversationSurface?.();
            setWorkspaceToolsOpen(true);
          },
        },
        sourceTabId,
      ).catch((error: unknown) =>
        toast.error(error instanceof Error ? error.message : String(error)),
      );
    },
    [
      onEnsureConversationSurface,
      openExtensionLink,
      openExternalUrl,
      setWorkspaceToolsOpen,
      shellUnderlayHiddenRef,
    ],
  );

  const openMcpAppTab = useCallback(
    (input: { instanceKey: string; appKey: string; sessionKey: string; tabTitle: string }) => {
      const existing = workspaceToolTabsRef.current.find(
        (tab): tab is WorkspaceMcpAppToolTab =>
          tab.kind === "mcp-app" && tab.instanceKey === input.instanceKey,
      );
      if (existing) {
        if (existing.tabTitle !== input.tabTitle || existing.sessionKey !== input.sessionKey) {
          setWorkspaceToolTabs((prev) =>
            prev.map((tab) =>
              tab.kind === "mcp-app" && tab.instanceKey === input.instanceKey
                ? { ...tab, tabTitle: input.tabTitle, sessionKey: input.sessionKey }
                : tab,
            ),
          );
        }
        setActiveWorkspaceToolTabId(existing.id);
      } else {
        const created = createMcpAppWorkspaceToolTab(input);
        setWorkspaceToolTabs((prev) => [...prev, created]);
        setActiveWorkspaceToolTabId(created.id);
      }
      enterWorkspaceToolsFullScreen();
    },
    [enterWorkspaceToolsFullScreen, setWorkspaceToolTabs],
  );

  const closeMcpAppTab = useCallback(
    (instanceKey: string) => {
      const existing = workspaceToolTabsRef.current.find(
        (tab): tab is WorkspaceMcpAppToolTab =>
          tab.kind === "mcp-app" && tab.instanceKey === instanceKey,
      );
      if (!existing) {
        return;
      }
      const next = closeWorkspaceToolTab(
        workspaceToolTabsRef.current,
        activeWorkspaceToolTabIdRef.current,
        existing.id,
      );
      setWorkspaceToolTabs(next.tabs);
      setActiveWorkspaceToolTabId(next.activeId);
    },
    [setWorkspaceToolTabs],
  );

  const applySnapshot = useCallback(
    (snapshot: DesktopWorkspaceToolsSnapshot) => {
      const sync = syncRef.current;
      if (sync && snapshot.revision < sync.revision) return;
      if (snapshot.reveal) setWorkspaceToolsOpen(true);
      if (sync && snapshot.revision === sync.revision) return;

      const signature = tabSignature(snapshot.tabs, snapshot.activeTabId);
      // The host can echo our write before or after its reply. Only an acknowledgment
      // of the submitted list can advance the revision used by queued edits.
      if (sync && signature === sync.signature) {
        sync.revision = snapshot.revision;
        return;
      }

      // Invalidate old writers synchronously, before React commits the new list.
      const nextBase = Symbol();
      syncRef.current = { base: nextBase, revision: snapshot.revision, signature, pending: null };
      setTabState((current) => ({
        base: nextBase,
        tabs: [...snapshot.tabs, ...current.tabs.filter((tab) => tab.kind === "mcp-app")],
      }));
      const currentActiveIsMcpApp = workspaceToolTabsRef.current.some(
        (tab) => tab.kind === "mcp-app" && tab.id === activeWorkspaceToolTabIdRef.current,
      );
      if (!currentActiveIsMcpApp) setActiveWorkspaceToolTabId(snapshot.activeTabId);
    },
    [setWorkspaceToolsOpen],
  );

  useEffect(() => {
    if (!runtimeApiReady || !runtimeHostKind || !snapshotReady || webHostAuthRequired) {
      return;
    }
    let disposed = false;
    const receive = (snapshot: DesktopWorkspaceToolsSnapshot) => {
      if (!disposed) applySnapshot(snapshot);
    };
    const unsubscribe = subscribeWorkspaceToolTabsUpdates(receive);
    void fetchWorkspaceToolTabs()
      .then(receive)
      .catch((error: unknown) => {
        console.error("[workspace-tabs] failed to restore Desktop tabs", error);
      });
    return () => {
      disposed = true;
      syncRef.current = null;
      unsubscribe();
    };
  }, [
    runtimeApiReady,
    runtimeHostKind,
    snapshotReady,
    webHostAuthRequired,
    fetchWorkspaceToolTabs,
    subscribeWorkspaceToolTabsUpdates,
    applySnapshot,
  ]);

  useEffect(() => {
    const sync = syncRef.current;
    if (!sync || sync.base !== base) return;
    const tabs = workspaceToolTabs.filter(
      (tab): tab is DesktopWorkspaceToolTab => tab.kind !== "mcp-app",
    );
    const activeTabId = tabs.some((tab) => tab.id === activeWorkspaceToolTabId)
      ? activeWorkspaceToolTabId
      : defaultActiveWorkspaceToolTabId(tabs);
    const signature = tabSignature(tabs, activeTabId);
    if (signature === sync.signature) return;

    let cancelled = false;
    const runPersist = async () => {
      if (cancelled || sync !== syncRef.current || signature === sync.signature) return;
      sync.signature = signature;
      try {
        const result = await persistWorkspaceToolTabs({
          expectedRevision: sync.revision,
          tabs,
          activeTabId,
        });
        // A conflict returns the authoritative snapshot even if the push is delayed.
        if (syncRef.current === sync) applySnapshot(result);
      } catch (error: unknown) {
        if (sync.signature === signature) sync.signature = "";
        console.error("[workspace-tabs] failed to persist Desktop tabs", error);
      }
    };
    const pending = (sync.pending ? sync.pending.then(runPersist) : runPersist()).finally(() => {
      if (sync.pending === pending) sync.pending = null;
    });
    sync.pending = pending;
    return () => {
      cancelled = true;
    };
  }, [activeWorkspaceToolTabId, applySnapshot, base, persistWorkspaceToolTabs, workspaceToolTabs]);

  const activeTab = findWorkspaceToolTab(workspaceToolTabs, activeWorkspaceToolTabId);
  const tabVisibilityContext = {
    workspaceRoot: snapshot?.workspaceRoot ?? "",
    sessionKey: snapshot?.activeSession?.sessionId ?? "",
  };
  if (snapshot) {
    const visibleTabs = workspaceToolTabs.filter((tab) =>
      isWorkspaceToolTabVisibleInContext(tab, tabVisibilityContext),
    );
    const activeVisible =
      activeTab !== undefined &&
      isWorkspaceToolTabVisibleInContext(activeTab, tabVisibilityContext);
    if (!activeVisible && visibleTabs.length > 0) {
      setActiveWorkspaceToolTabId(defaultActiveWorkspaceToolTabId(visibleTabs));
    } else if (!activeVisible && activeWorkspaceToolTabId !== "") {
      setActiveWorkspaceToolTabId("");
    }
  }

  useEffect(() => {
    const shell = getElectronShellBridge();
    if (!shell) {
      return;
    }
    return shell.subscribeOpenUrl((url) => openWorkspaceUrl(url));
  }, [openWorkspaceUrl]);

  const visibleWorkspaceToolTabs = useMemo(
    () =>
      workspaceToolTabs.filter((tab) =>
        isWorkspaceToolTabVisibleInContext(tab, {
          workspaceRoot: snapshot?.workspaceRoot ?? "",
          sessionKey: snapshot?.activeSession?.sessionId ?? "",
        }),
      ),
    [snapshot?.activeSession?.sessionId, snapshot?.workspaceRoot, workspaceToolTabs],
  );

  return {
    setWorkspaceToolsOpen,
    visibleWorkspaceToolTabs,
    workspaceToolTabs,
    setWorkspaceToolTabs,
    activeWorkspaceToolTabId,
    setActiveWorkspaceToolTabId,
    workspaceToolsWidthRatio,
    setWorkspaceToolsWidthRatio,
    browserTabEnabled,

    workspaceFileRevealNonce,
    workspaceFileRevealTargetId,
    workspaceFileRevealPath,
    workspaceFileRevealAbsolutePath,
    workspaceFileRevealScope,
    workspaceFileRevealViewMode,
    workspaceFileRevealDirectoryOnly,
    workspaceFileRevealLocation,
    openEditorFile,
    openWorkspaceFile,
    openWorkspaceFileInNewTab,
    openWorkspaceFileOnTab,
    revealWorkspaceDirectory,
    revealWorkspaceDirectoryOnTab,
    focusWorkspaceToolTab,

    openGitTab,
    openWorkspaceUrl,
    openMcpAppTab,
    closeMcpAppTab,
  };
}
