import { useCallback } from "react";
import i18n from "@/lib/i18n";
import { resolveWorkspaceGroupingRoot } from "@spiritagent/ui/workspace-grouping";
import type {
  DesktopSnapshot,
  HostTextFileStatResult,
  ModelRef,
  QueryWorkspaceFileReferenceSuggestionsRequest,
  WorkLocationKind,
  WorkspaceCapabilityTrustDecision,
  WorkspaceContentSearchRequest,
  WorkspaceContentSearchResult,
  WorkspaceExplorerListResult,
  WorkspaceFileReferenceSuggestionsResponse,
  WorkspaceReadTextFileResult,
  WriteHostTextFileRequest,
  WriteWorkspaceTextFileRequest,
} from "@spiritagent/api/types";
import {
  describeError,
  isRemoteWebHostClient,
  requireApi,
  webPollRequestForSnapshot,
  withApi,
} from "./helpers";
import type { DesktopRuntimeCore } from "./types";
import type { WorkspaceSelection } from "./workspace-switch";

export function useWorkspaceRuntime(core: DesktopRuntimeCore) {
  const {
    api,
    snapshotRef,
    sessionsRef,
    webViewingSessionIdRef,
    sessionNavigationGenerationRef,
    pendingSessionNavigationRef,
    pendingPaneModelSwitchesRef,
    setBusyAction,
    beginWorkspaceSwitch,
    setQuestionError,
    setRuntimeError,
    advanceSessionNavigationGeneration,
    applySnapshot,
    refreshSessions,
    acknowledgeSessionAttention,
    syncWebViewingSessionId,
    stashSessionUi,
    restoreSessionUi,
    evictSessionUi,
    pruneSessionUiCache,
  } = core;

  const switchWorkspace = useCallback(
    async (target: WorkspaceSelection, sessionId?: string): Promise<boolean> => {
      if (!api) return false;
      const change = beginWorkspaceSwitch(sessionId, target);
      let switched = false;
      const applyWorkspace = (next: DesktopSnapshot) => {
        const previousSessionId = snapshotRef.current?.activeSession?.sessionId;
        applySnapshot(next, { fromWorkspaceSwitch: true });
        if (!sessionId) {
          // Keep edits made while switching if the host reused the same draft.
          if (previousSessionId !== snapshotRef.current?.activeSession?.sessionId) {
            restoreSessionUi(snapshotRef.current);
          }
          void refreshSessions();
        }
      };
      try {
        if (!sessionId) stashSessionUi(snapshotRef.current);
        const next = sessionId
          ? await api.switchPaneWorkspace({ sessionId, ...target })
          : await api.bootstrap({ ...target, locale: i18n.resolvedLanguage ?? i18n.language });
        if (!change.isCurrent()) return false;
        applyWorkspace(next);
        switched = true;
        setQuestionError("");
        let gitError = "";
        while (change.isCurrent()) {
          const queued = change.takeGitChoice(snapshotRef.current);
          if (!queued) break;
          const { choice, git } = queued;
          try {
            let updated: DesktopSnapshot;
            if ("selectedBranch" in choice) {
              const branch = choice.selectedBranch;
              if (!git.branches.includes(branch)) {
                throw new Error(i18n.t("error.branchNotFound", { branch }));
              }
              updated = sessionId
                ? await api.setPanePendingGitBranch({ sessionId, branch })
                : await api.setPendingGitBranch(branch);
            } else {
              const { workLocation } = choice;
              updated = sessionId
                ? await api.setPaneWorkLocation({ sessionId, workLocation })
                : await api.setWorkLocation(workLocation);
            }
            if (!change.isCurrent()) return false;
            applySnapshot(updated, { fromWorkspaceSwitch: true });
          } catch (error) {
            // A deleted branch must not discard a separate work location choice.
            if (!change.isCurrent()) return false;
            gitError = describeError(error);
          }
        }
        setRuntimeError(gitError);
        return true;
      } catch (error) {
        if (!change.isCurrent()) return false;
        if (!switched && change.supersededPrevious) {
          // The host may have committed the first choice before rejecting the replacement.
          const request = webPollRequestForSnapshot(
            api.kind,
            snapshotRef.current,
            webViewingSessionIdRef.current,
          );
          const current = await api.poll(request).catch(() => null);
          if (!change.isCurrent()) return false;
          if (current) applyWorkspace(current);
        }
        setRuntimeError(describeError(error));
        return switched;
      } finally {
        change.finish();
      }
    },
    [
      api,
      applySnapshot,
      beginWorkspaceSwitch,
      refreshSessions,
      restoreSessionUi,
      setQuestionError,
      setRuntimeError,
      snapshotRef,
      stashSessionUi,
      webViewingSessionIdRef,
    ],
  );

  const switchWorkspaceRoot = useCallback(
    (workspaceRoot: string) => switchWorkspace({ workspaceBinding: "project", workspaceRoot }),
    [switchWorkspace],
  );
  const switchToNoWorkspaceBinding = useCallback(
    () => switchWorkspace({ workspaceBinding: "none" }),
    [switchWorkspace],
  );
  const switchPaneWorkspace = useCallback(
    (sessionId: string, workspaceRoot: string) =>
      switchWorkspace({ workspaceBinding: "project", workspaceRoot }, sessionId),
    [switchWorkspace],
  );
  const switchPaneToNoWorkspaceBinding = useCallback(
    (sessionId: string) => switchWorkspace({ workspaceBinding: "none" }, sessionId),
    [switchWorkspace],
  );

  const switchPaneModel = useCallback(
    async (sessionId: string, modelRef: ModelRef): Promise<boolean> => {
      if (!api) {
        return false;
      }
      // Model changes and sends from one pane must reach the host in selection order.
      const pending = pendingPaneModelSwitchesRef.current;
      const previous = pending.get(sessionId);
      const change = (async () => {
        if (previous) await previous;
        try {
          const next = await api.switchPaneModel({ sessionId, modelRef });
          applySnapshot(next);
          setQuestionError("");
          setRuntimeError("");
          return true;
        } catch (error) {
          setRuntimeError(describeError(error));
          return false;
        }
      })();
      pending.set(sessionId, change);
      try {
        return await change;
      } finally {
        if (pending.get(sessionId) === change) pending.delete(sessionId);
      }
    },
    [api, applySnapshot, pendingPaneModelSwitchesRef, setQuestionError, setRuntimeError],
  );

  const setPanePendingGitBranch = useCallback(
    async (sessionId: string, branch: string): Promise<boolean> => {
      if (!api) {
        return false;
      }
      try {
        const next = await api.setPanePendingGitBranch({ sessionId, branch });
        applySnapshot(next);
        setRuntimeError("");
        return true;
      } catch (error) {
        setRuntimeError(describeError(error));
        return false;
      }
    },
    [api, applySnapshot, setRuntimeError],
  );

  const setPaneWorkLocation = useCallback(
    async (sessionId: string, workLocation: WorkLocationKind): Promise<boolean> => {
      if (!api) {
        return false;
      }
      try {
        const next = await api.setPaneWorkLocation({ sessionId, workLocation });
        applySnapshot(next);
        setRuntimeError("");
        return true;
      } catch (error) {
        setRuntimeError(describeError(error));
        return false;
      }
    },
    [api, applySnapshot, setRuntimeError],
  );

  const rememberWorkspaceRoot = useCallback(
    async (workspaceRoot: string): Promise<boolean> => {
      if (!api?.rememberWorkspaceRoot) {
        setRuntimeError(i18n.t("error.hostNotSupportAddWorkspace"));
        return false;
      }
      setBusyAction("bootstrap");
      try {
        const next = await api.rememberWorkspaceRoot({ workspaceRoot });
        applySnapshot(next);
        setRuntimeError("");
        return true;
      } catch (error) {
        setRuntimeError(describeError(error));
        return false;
      } finally {
        setBusyAction("");
      }
    },
    [api, applySnapshot, setBusyAction, setRuntimeError],
  );

  const removeWorkspace = useCallback(
    async (workspacePath: string) => {
      const forgetWorkspace = api?.forgetWorkspace;
      if (!api || !forgetWorkspace) {
        return;
      }
      const normalizedTarget = workspacePath.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
      const workspaceSessions = sessionsRef.current.filter((s) => {
        const rawRoot = (s.workspaceRoot ?? "").trim();
        if (!rawRoot) {
          return false;
        }
        const groupingRoot = resolveWorkspaceGroupingRoot(rawRoot)
          .replace(/\\/g, "/")
          .replace(/\/+$/, "")
          .toLowerCase();
        return groupingRoot === normalizedTarget;
      });
      const navGeneration = advanceSessionNavigationGeneration();
      setBusyAction("session-mutation");
      const run = (async () => {
        try {
          for (const session of workspaceSessions) {
            await api.deleteSession(session.sessionId);
            acknowledgeSessionAttention(session.sessionId);
            evictSessionUi(session.sessionId);
          }
          const next = await forgetWorkspace({ workspaceRoot: workspacePath });
          if (navGeneration !== sessionNavigationGenerationRef.current) {
            return;
          }
          const currentViewing = webViewingSessionIdRef.current.trim();
          const activeSnapshotRoot = (snapshotRef.current?.workspaceRoot ?? "").trim();
          const activeGroupingRoot = activeSnapshotRoot
            ? resolveWorkspaceGroupingRoot(activeSnapshotRoot)
                .replace(/\\/g, "/")
                .replace(/\/+$/, "")
                .toLowerCase()
            : "";
          const viewingDeletedWorkspace =
            !currentViewing ||
            workspaceSessions.some((session) => session.sessionId === currentViewing) ||
            (snapshotRef.current?.activeSession?.sessionId === currentViewing &&
              activeGroupingRoot === normalizedTarget);
          if (isRemoteWebHostClient(api.kind) && viewingDeletedWorkspace) {
            syncWebViewingSessionId(next.activeSession?.sessionId, { allowClear: true });
          }
          applySnapshot(next, { navGeneration });
          pruneSessionUiCache();
          if (!isRemoteWebHostClient(api.kind) || viewingDeletedWorkspace) {
            restoreSessionUi(next);
          }
          setRuntimeError("");
          void refreshSessions();
        } catch (error) {
          if (navGeneration === sessionNavigationGenerationRef.current) {
            setRuntimeError(describeError(error));
          }
        } finally {
          if (navGeneration === sessionNavigationGenerationRef.current) {
            setBusyAction("");
          }
        }
      })();
      const navPromise = run.then(
        () => true,
        () => false,
      );
      pendingSessionNavigationRef.current = { kind: "delete", promise: navPromise };
      try {
        await run;
      } finally {
        if (pendingSessionNavigationRef.current?.promise === navPromise) {
          pendingSessionNavigationRef.current = null;
        }
      }
    },
    [
      acknowledgeSessionAttention,
      advanceSessionNavigationGeneration,
      api,
      applySnapshot,
      evictSessionUi,
      pendingSessionNavigationRef,
      pruneSessionUiCache,
      refreshSessions,
      restoreSessionUi,
      sessionNavigationGenerationRef,
      sessionsRef,
      setBusyAction,
      setRuntimeError,
      snapshotRef,
      syncWebViewingSessionId,
      webViewingSessionIdRef,
    ],
  );

  const replyWorkspaceCapabilityTrust = useCallback(
    async (decision: WorkspaceCapabilityTrustDecision) => {
      if (!api) {
        return;
      }
      setBusyAction("workspaceTrust");
      try {
        const next = await api.replyWorkspaceCapabilityTrust({ decision });
        applySnapshot(next);
        setRuntimeError("");
      } catch (error) {
        setRuntimeError(describeError(error));
      } finally {
        setBusyAction("");
      }
    },
    [api, applySnapshot, setBusyAction, setRuntimeError],
  );

  const listWorkspaceFileReferenceSuggestions = useCallback(
    async (
      request: QueryWorkspaceFileReferenceSuggestionsRequest,
    ): Promise<WorkspaceFileReferenceSuggestionsResponse> =>
      withApi(api, Promise.resolve(null), (host) =>
        host.listWorkspaceFileReferenceSuggestions(request),
      ),
    [api],
  );

  const primeWorkspaceFileReferenceIndex = useCallback(async (): Promise<void> => {
    if (!api) {
      return;
    }
    await api.primeWorkspaceFileReferenceIndex();
  }, [api]);

  const getWorkspaceFileReferenceIndex = useCallback(
    async () =>
      withApi(api, Promise.resolve({ ready: false, files: [] }), (host) =>
        host.getWorkspaceFileReferenceIndex(),
      ),
    [api],
  );

  const listWorkspaceExplorerChildren = useCallback(
    async (relativePath: string): Promise<WorkspaceExplorerListResult> =>
      withApi(api, Promise.resolve({ entries: [] }), (host) =>
        host.listWorkspaceExplorerChildren(relativePath),
      ),
    [api],
  );

  const readWorkspaceTextFile = useCallback(
    async (relativePath: string): Promise<WorkspaceReadTextFileResult> =>
      requireApi(api).readWorkspaceTextFile(relativePath),
    [api],
  );

  const searchWorkspaceContent = useCallback(
    async (request: WorkspaceContentSearchRequest): Promise<WorkspaceContentSearchResult> =>
      requireApi(api).searchWorkspaceContent(request),
    [api],
  );

  const writeWorkspaceTextFile = useCallback(
    async (request: WriteWorkspaceTextFileRequest): Promise<void> =>
      requireApi(api).writeWorkspaceTextFile(request),
    [api],
  );

  const readHostTextFile = useCallback(
    async (absolutePath: string): Promise<WorkspaceReadTextFileResult> =>
      requireApi(api).readHostTextFile(absolutePath),
    [api],
  );

  const writeHostTextFile = useCallback(
    async (request: WriteHostTextFileRequest): Promise<void> =>
      requireApi(api).writeHostTextFile(request),
    [api],
  );

  const statHostTextFile = useCallback(
    async (absolutePath: string): Promise<HostTextFileStatResult> =>
      requireApi(api).statHostTextFile(absolutePath),
    [api],
  );

  return {
    switchWorkspaceRoot,
    switchToNoWorkspaceBinding,
    switchPaneWorkspace,
    switchPaneModel,
    setPanePendingGitBranch,
    setPaneWorkLocation,
    switchPaneToNoWorkspaceBinding,
    rememberWorkspaceRoot,
    removeWorkspace,
    replyWorkspaceCapabilityTrust,
    listWorkspaceFileReferenceSuggestions,
    primeWorkspaceFileReferenceIndex,
    getWorkspaceFileReferenceIndex,
    listWorkspaceExplorerChildren,
    readWorkspaceTextFile,
    searchWorkspaceContent,
    writeWorkspaceTextFile,
    readHostTextFile,
    writeHostTextFile,
    statHostTextFile,
  };
}
