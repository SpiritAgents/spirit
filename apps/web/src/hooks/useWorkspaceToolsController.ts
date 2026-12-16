import { toast } from "sonner";
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MutableRefObject,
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
  addWorkspaceToolTab,
  closeWorkspaceToolTab,
  createInitialWorkspaceToolsState,
  createMcpAppWorkspaceToolTab,
  defaultActiveWorkspaceToolTabId,
  findWorkspaceToolTab,
  isWorkspaceToolTabKind,
  isWorkspaceToolTabVisibleInContext,
  focusFirstTabOfKind,
  type WorkspaceMcpAppToolTab,
  type WorkspaceToolTab,
} from "@/lib/workspace-tool-tabs";
import {
  buildOpenEditorFileInNewTabNavigation,
  buildOpenEditorFileNavigation,
  findFilesTabWithWorkspacePath,
  resolveWorkspaceFilesTab,
  type EditorFileTarget,
  type WorkspaceEditorViewMode,
} from "@/lib/workspace-editor-navigation";

import { resolveWorkspaceGitTab } from "@/lib/workspace-git-navigation";
import { openWorkspaceUrlWithFallback } from "@/lib/workspace-url-navigation";
import type { DesktopSnapshot } from "@spiritagent/api/types";

type ObservedPlanState =
  | { initialized: false }
  | {
      initialized: true;
      sessionId: string | null;
      exists: boolean;
      modifiedAtUnixMs: number | undefined;
    };

function resolveWorkspacePlanReveal(
  tabs: WorkspaceToolTab[],
  activeTabId: string,
): {
  nextTabs?: WorkspaceToolTab[];
  nextActiveTabId?: string;
  targetFilesTabId: string;
} {
  const activeTab = findWorkspaceToolTab(tabs, activeTabId);
  if (isWorkspaceToolTabKind(activeTab, "files")) {
    return { targetFilesTabId: activeTabId };
  }
  const firstFilesId = focusFirstTabOfKind(tabs, "files");
  if (firstFilesId) {
    return { nextActiveTabId: firstFilesId, targetFilesTabId: firstFilesId };
  }
  const added = addWorkspaceToolTab(tabs, "files");
  return {
    nextTabs: added.tabs,
    nextActiveTabId: added.activeId,
    targetFilesTabId: added.activeId,
  };
}

export type UseWorkspaceToolsControllerOptions = {
  runtime: DesktopRuntime;
  snapshot: DesktopSnapshot | null;
  activeSessionId: string | null;
  onEnsureConversationSurface?: () => void;
  shellUnderlayHiddenRef?: MutableRefObject<boolean>;
};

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
  const [workspaceToolTabs, setWorkspaceToolTabs] = useState(() => initialWorkspaceTools.tabs);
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
  const getWorkspaceToolTabs = useCallback(() => workspaceToolTabsRef.current, []);
  const getActiveWorkspaceToolTabId = useCallback(() => activeWorkspaceToolTabIdRef.current, []);
  const workspaceToolsHostReadyRef = useRef(false);
  const workspaceToolsHostSignatureRef = useRef("");
  const workspaceToolsHostRevisionRef = useRef(-1);
  const persistInFlightRef = useRef<Promise<void> | null>(null);
  const browserTabEnabled = runtime.hostKind === "electron";
  const runtimeApiReady = runtime.apiReady;
  const runtimeHostKind = runtime.hostKind;
  const webHostAuthRequired = runtime.webHostAuthRequired;
  const snapshotReady = snapshot != null;
  const fetchWorkspaceToolTabs = runtime.getWorkspaceToolTabs;
  const subscribeWorkspaceToolTabsUpdates = runtime.subscribeWorkspaceToolTabsUpdates;
  const persistWorkspaceToolTabs = runtime.syncWorkspaceToolTabs;
  const openExternalUrl = runtime.openExternalUrl;

  const [workspaceFilesPlanRevealNonce, setWorkspaceFilesPlanRevealNonce] = useState(0);
  const [workspaceFilesPlanRevealTargetId, setWorkspaceFilesPlanRevealTargetId] = useState<
    string | null
  >(null);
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
  const [workspaceFileRevealLine, setWorkspaceFileRevealLine] = useState<number | null>(null);
  const [workspaceFileRevealColumn, setWorkspaceFileRevealColumn] = useState<number | null>(null);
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
      setWorkspaceFileRevealLine(target.reveal?.line ?? null);
      setWorkspaceFileRevealColumn(target.reveal?.column ?? null);
      if (target.scope === "workspace") {
        setWorkspaceFileRevealPath(target.relativePath);
        setWorkspaceFileRevealAbsolutePath("");
      } else {
        setWorkspaceFileRevealPath("");
        setWorkspaceFileRevealAbsolutePath(target.absolutePath);
      }
      setWorkspaceFileRevealNonce((value) => value + 1);
    },
    [recordOpenedFile, setWorkspaceToolsOpen],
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
        reveal?: import("@/lib/workspace-editor-navigation").EditorFileRevealLocation;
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
        reveal?: import("@/lib/workspace-editor-navigation").EditorFileRevealLocation;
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
    [setWorkspaceToolsOpen],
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
    [setWorkspaceToolsOpen],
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
        reveal?: import("@/lib/workspace-editor-navigation").EditorFileRevealLocation;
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

  const openWorkspacePlan = useCallback(() => {
    setWorkspaceToolsOpen(true);
    const resolution = resolveWorkspacePlanReveal(
      workspaceToolTabsRef.current,
      activeWorkspaceToolTabIdRef.current,
    );
    if (resolution.nextTabs) {
      setWorkspaceToolTabs(resolution.nextTabs);
    }
    if (resolution.nextActiveTabId) {
      setActiveWorkspaceToolTabId(resolution.nextActiveTabId);
    }
    setWorkspaceFilesPlanRevealTargetId(resolution.targetFilesTabId);
    setWorkspaceFilesPlanRevealNonce((value) => value + 1);
  }, [setWorkspaceToolsOpen]);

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
    [enterWorkspaceToolsFullScreen],
  );

  const closeMcpAppTab = useCallback((instanceKey: string) => {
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
  }, []);

  useEffect(() => {
    workspaceToolsHostReadyRef.current = false;
    workspaceToolsHostRevisionRef.current = -1;
    if (!runtimeApiReady || !runtimeHostKind || !snapshotReady || webHostAuthRequired) {
      return;
    }
    let disposed = false;
    const applySnapshot = (
      snapshot: import("@spiritagent/api/types").DesktopWorkspaceToolsSnapshot,
    ) => {
      if (disposed || snapshot.revision < workspaceToolsHostRevisionRef.current) {
        return;
      }
      workspaceToolsHostRevisionRef.current = snapshot.revision;
      workspaceToolsHostSignatureRef.current = JSON.stringify({
        tabs: snapshot.tabs,
        activeTabId: snapshot.activeTabId,
      });
      const currentMcpAppTabs = workspaceToolTabsRef.current.filter(
        (tab): tab is WorkspaceMcpAppToolTab => tab.kind === "mcp-app",
      );
      const currentActiveIsMcpApp = currentMcpAppTabs.some(
        (tab) => tab.id === activeWorkspaceToolTabIdRef.current,
      );
      setWorkspaceToolTabs([...snapshot.tabs, ...currentMcpAppTabs]);
      setActiveWorkspaceToolTabId(
        currentActiveIsMcpApp ? activeWorkspaceToolTabIdRef.current : snapshot.activeTabId,
      );
      workspaceToolsHostReadyRef.current = true;
      if (snapshot.reveal) {
        setWorkspaceToolsOpen(true);
      }
    };
    const unsubscribe = subscribeWorkspaceToolTabsUpdates(applySnapshot);
    void fetchWorkspaceToolTabs()
      .then(applySnapshot)
      .catch((error: unknown) => {
        console.error("[workspace-tabs] failed to restore Desktop tabs", error);
      });
    return () => {
      disposed = true;
      workspaceToolsHostReadyRef.current = false;
      unsubscribe();
    };
  }, [
    runtimeApiReady,
    runtimeHostKind,
    snapshotReady,
    webHostAuthRequired,
    fetchWorkspaceToolTabs,
    subscribeWorkspaceToolTabsUpdates,
    setWorkspaceToolsOpen,
  ]);

  useEffect(() => {
    if (
      !runtimeApiReady ||
      !runtimeHostKind ||
      !snapshotReady ||
      webHostAuthRequired ||
      !workspaceToolsHostReadyRef.current
    ) {
      return;
    }
    const persistableTabs = workspaceToolTabs.filter(
      (tab): tab is import("@spiritagent/api/types").DesktopWorkspaceToolTab =>
        tab.kind !== "mcp-app",
    );
    const persistableActiveId = persistableTabs.some((tab) => tab.id === activeWorkspaceToolTabId)
      ? activeWorkspaceToolTabId
      : defaultActiveWorkspaceToolTabId(persistableTabs);
    const signature = JSON.stringify({
      tabs: persistableTabs,
      activeTabId: persistableActiveId,
    });
    if (signature === workspaceToolsHostSignatureRef.current) {
      return;
    }
    let cancelled = false;
    const runPersist = async () => {
      if (
        cancelled ||
        !workspaceToolsHostReadyRef.current ||
        signature === workspaceToolsHostSignatureRef.current
      ) {
        return;
      }
      workspaceToolsHostSignatureRef.current = signature;
      try {
        const nextSnapshot = await persistWorkspaceToolTabs({
          expectedRevision: workspaceToolsHostRevisionRef.current,
          tabs: persistableTabs,
          activeTabId: persistableActiveId,
        });
        if (
          workspaceToolsHostReadyRef.current &&
          nextSnapshot &&
          typeof nextSnapshot.revision === "number" &&
          nextSnapshot.revision > workspaceToolsHostRevisionRef.current
        ) {
          workspaceToolsHostRevisionRef.current = nextSnapshot.revision;
        }
      } catch (error: unknown) {
        if (!cancelled && workspaceToolsHostSignatureRef.current === signature) {
          workspaceToolsHostSignatureRef.current = "";
        }
        console.error("[workspace-tabs] failed to persist Desktop tabs", error);
      }
    };
    const previous = persistInFlightRef.current;
    const current = (previous ? previous.then(runPersist) : runPersist()).finally(() => {
      if (persistInFlightRef.current === current) {
        persistInFlightRef.current = null;
      }
    });
    persistInFlightRef.current = current;
    return () => {
      cancelled = true;
    };
  }, [
    activeWorkspaceToolTabId,
    runtimeApiReady,
    runtimeHostKind,
    snapshotReady,
    webHostAuthRequired,
    persistWorkspaceToolTabs,
    workspaceToolTabs,
  ]);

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

  const [observedPlan, setObservedPlan] = useState<ObservedPlanState>({ initialized: false });
  const [planAutoOpenRequestNonce, setPlanAutoOpenRequestNonce] = useState(0);
  const plan = snapshot?.plan;
  const planSessionId = snapshot?.activeSession?.sessionId ?? null;

  if (
    plan &&
    (!observedPlan.initialized ||
      observedPlan.sessionId !== planSessionId ||
      observedPlan.exists !== plan.exists ||
      observedPlan.modifiedAtUnixMs !== plan.modifiedAtUnixMs)
  ) {
    const sessionChanged = observedPlan.initialized && observedPlan.sessionId !== planSessionId;
    const created =
      observedPlan.initialized && !sessionChanged && !observedPlan.exists && plan.exists;
    const modified =
      observedPlan.initialized &&
      !sessionChanged &&
      plan.exists &&
      plan.modifiedAtUnixMs !== undefined &&
      observedPlan.modifiedAtUnixMs !== undefined &&
      plan.modifiedAtUnixMs !== observedPlan.modifiedAtUnixMs;

    setObservedPlan({
      initialized: true,
      sessionId: planSessionId,
      exists: plan.exists,
      modifiedAtUnixMs: plan.modifiedAtUnixMs,
    });

    if (created || modified) {
      const resolution = resolveWorkspacePlanReveal(workspaceToolTabs, activeWorkspaceToolTabId);
      if (resolution.nextTabs) {
        setWorkspaceToolTabs(resolution.nextTabs);
      }
      if (resolution.nextActiveTabId) {
        setActiveWorkspaceToolTabId(resolution.nextActiveTabId);
      }
      setWorkspaceFilesPlanRevealTargetId(resolution.targetFilesTabId);
      setWorkspaceFilesPlanRevealNonce((value) => value + 1);
      setPlanAutoOpenRequestNonce((value) => value + 1);
    }
  }

  const openWorkspaceToolsChrome = useEffectEvent(() => {
    setWorkspaceToolsOpen(true);
  });

  useEffect(() => {
    if (planAutoOpenRequestNonce > 0) {
      openWorkspaceToolsChrome();
    }
  }, [planAutoOpenRequestNonce]);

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
    getWorkspaceToolTabs,
    getActiveWorkspaceToolTabId,
    workspaceToolsWidthRatio,
    setWorkspaceToolsWidthRatio,
    browserTabEnabled,

    workspaceFilesPlanRevealNonce,
    workspaceFilesPlanRevealTargetId,
    workspaceFileRevealNonce,
    workspaceFileRevealTargetId,
    workspaceFileRevealPath,
    workspaceFileRevealAbsolutePath,
    workspaceFileRevealScope,
    workspaceFileRevealViewMode,
    workspaceFileRevealDirectoryOnly,
    workspaceFileRevealLine,
    workspaceFileRevealColumn,
    openEditorFile,
    openWorkspaceFile,
    openWorkspaceFileInNewTab,
    openWorkspaceFileOnTab,
    revealWorkspaceDirectory,
    revealWorkspaceDirectoryOnTab,
    focusWorkspaceToolTab,

    openGitTab,
    openWorkspacePlan,
    openWorkspaceUrl,
    openMcpAppTab,
    closeMcpAppTab,
  };
}
