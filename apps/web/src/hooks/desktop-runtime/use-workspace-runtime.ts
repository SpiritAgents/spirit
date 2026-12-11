import { useCallback } from "react";
import i18n from "@/lib/i18n";
import { resolveWorkspaceGroupingRoot } from "@spiritagent/ui/workspace-grouping";
import type {
  HostTextFileStatResult,
  ModelRef,
  QueryWorkspaceFileReferenceSuggestionsRequest,
  ReadWorkspaceTextFileOptions,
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
import { describeError, requireApi, withApi } from "./helpers";
import type { DesktopRuntimeCore } from "./types";

export function useWorkspaceRuntime(core: DesktopRuntimeCore) {
  const {
    api,
    snapshotRef,
    sessionsRef,
    setBusyAction,
    setPaneWorkspaceBusySessionId,
    setQuestionError,
    setRuntimeError,
    applySnapshot,
    refreshSessions,
    acknowledgeSessionAttention,
    stashSessionUi,
    restoreSessionUi,
  } = core;

  const switchWorkspaceRoot = useCallback(
    async (workspaceRoot: string): Promise<boolean> => {
      if (!api) {
        return false;
      }
      setBusyAction("bootstrap");
      try {
        stashSessionUi(snapshotRef.current);
        const locale = i18n.resolvedLanguage ?? i18n.language;
        const next = await api.bootstrap({ workspaceRoot, workspaceBinding: "project", locale });
        applySnapshot(next);
        restoreSessionUi(next);
        setQuestionError("");
        setRuntimeError("");
        void refreshSessions();
        return true;
      } catch (error) {
        setRuntimeError(describeError(error));
        return false;
      } finally {
        setBusyAction("");
      }
    },
    [
      api,
      applySnapshot,
      refreshSessions,
      restoreSessionUi,
      setBusyAction,
      setQuestionError,
      setRuntimeError,
      snapshotRef,
      stashSessionUi,
    ],
  );

  const switchToNoWorkspaceBinding = useCallback(async (): Promise<boolean> => {
    if (!api) {
      return false;
    }
    setBusyAction("bootstrap");
    try {
      stashSessionUi(snapshotRef.current);
      const locale = i18n.resolvedLanguage ?? i18n.language;
      const next = await api.bootstrap({ workspaceBinding: "none", locale });
      applySnapshot(next);
      restoreSessionUi(next);
      setQuestionError("");
      setRuntimeError("");
      void refreshSessions();
      return true;
    } catch (error) {
      setRuntimeError(describeError(error));
      return false;
    } finally {
      setBusyAction("");
    }
  }, [
    api,
    applySnapshot,
    refreshSessions,
    restoreSessionUi,
    setBusyAction,
    setQuestionError,
    setRuntimeError,
    snapshotRef,
    stashSessionUi,
  ]);

  const switchPaneWorkspace = useCallback(
    async (sessionId: string, workspaceRoot: string): Promise<boolean> => {
      if (!api) {
        return false;
      }
      setPaneWorkspaceBusySessionId(sessionId);
      try {
        const next = await api.switchPaneWorkspace({
          sessionId,
          workspaceRoot,
          workspaceBinding: "project",
        });
        applySnapshot(next, { fromPaneWorkspaceSwitch: true });
        setQuestionError("");
        setRuntimeError("");
        return true;
      } catch (error) {
        setRuntimeError(describeError(error));
        return false;
      } finally {
        setPaneWorkspaceBusySessionId(null);
      }
    },
    [api, applySnapshot, setPaneWorkspaceBusySessionId, setQuestionError, setRuntimeError],
  );

  const switchPaneModel = useCallback(
    async (sessionId: string, modelRef: ModelRef): Promise<boolean> => {
      if (!api) {
        return false;
      }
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
    },
    [api, applySnapshot, setQuestionError, setRuntimeError],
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

  const switchPaneToNoWorkspaceBinding = useCallback(
    async (sessionId: string): Promise<boolean> => {
      if (!api) {
        return false;
      }
      setPaneWorkspaceBusySessionId(sessionId);
      try {
        const next = await api.switchPaneWorkspace({
          sessionId,
          workspaceBinding: "none",
        });
        applySnapshot(next, { fromPaneWorkspaceSwitch: true });
        setQuestionError("");
        setRuntimeError("");
        return true;
      } catch (error) {
        setRuntimeError(describeError(error));
        return false;
      } finally {
        setPaneWorkspaceBusySessionId(null);
      }
    },
    [api, applySnapshot, setPaneWorkspaceBusySessionId, setQuestionError, setRuntimeError],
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
      if (!api?.forgetWorkspace) {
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
      setBusyAction("session-mutation");
      try {
        for (const session of workspaceSessions) {
          acknowledgeSessionAttention(session.sessionId);
          await api.deleteSession(session.sessionId);
        }
        const next = await api.forgetWorkspace({ workspaceRoot: workspacePath });
        applySnapshot(next);
        restoreSessionUi(next);
        setRuntimeError("");
        void refreshSessions();
      } catch (error) {
        setRuntimeError(describeError(error));
      } finally {
        setBusyAction("");
      }
    },
    [
      acknowledgeSessionAttention,
      api,
      applySnapshot,
      refreshSessions,
      restoreSessionUi,
      sessionsRef,
      setBusyAction,
      setRuntimeError,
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
    async (
      relativePath: string,
      options?: ReadWorkspaceTextFileOptions,
    ): Promise<WorkspaceReadTextFileResult> =>
      requireApi(api).readWorkspaceTextFile(relativePath, options),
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
