import { useCallback, useEffect } from "react";
import type { HostApi } from "@/host-api";
import type {
  CommitChangesRequest,
  DesktopSnapshot,
  GitCommitMessageSnapshot,
  GitHistorySnapshot,
  GitWorkingTreeSnapshot,
  ReadGitCommitMessageRequest,
  ReadGitHistoryRequest,
  SubmitGitChipRequest,
  WorkLocationKind,
} from "@spiritagent/api/types";
import {
  describeError,
  GIT_STATE_POLL_INTERVAL_MS,
  isCheckoutBlockedByLocalChanges,
  sanitizeGitErrorMessage,
  type BusyAction,
  type CheckoutGitBranchResult,
} from "./helpers";

export interface UseGitRuntimeOptions {
  api: HostApi | null;
  snapshot: DesktopSnapshot | null;
  applySnapshot: (next: DesktopSnapshot) => void;
  refreshSessions: () => Promise<void>;
  setBusyAction: (action: BusyAction) => void;
  setRuntimeError: (message: string) => void;
}

export function useGitRuntime({
  api,
  snapshot,
  applySnapshot,
  refreshSessions,
  setBusyAction,
  setRuntimeError,
}: UseGitRuntimeOptions) {
  const workspaceBinding = snapshot?.workspaceBinding;
  const gitIsRepository = snapshot?.git.isRepository;
  const gitWorkspaceRoot = snapshot?.workspaceRoot;

  useEffect(() => {
    if (
      !api ||
      gitWorkspaceRoot === undefined ||
      workspaceBinding !== "project" ||
      !gitIsRepository
    ) {
      return;
    }

    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let inFlight = false;

    const tick = async () => {
      if (cancelled) {
        return;
      }
      if (inFlight) {
        timer = setTimeout(tick, GIT_STATE_POLL_INTERVAL_MS);
        return;
      }
      if (typeof document !== "undefined" && document.visibilityState === "hidden") {
        timer = setTimeout(tick, GIT_STATE_POLL_INTERVAL_MS);
        return;
      }

      inFlight = true;
      try {
        const next = await api.refreshGitSnapshot();
        if (!cancelled && next) {
          applySnapshot(next);
        }
      } catch {
        // Background polling failures do not interrupt the main flow; Git APIs triggered by user actions still surface errors.
      } finally {
        inFlight = false;
        if (!cancelled) {
          timer = setTimeout(tick, GIT_STATE_POLL_INTERVAL_MS);
        }
      }
    };

    timer = setTimeout(tick, GIT_STATE_POLL_INTERVAL_MS);

    return () => {
      cancelled = true;
      if (timer) {
        clearTimeout(timer);
      }
    };
  }, [api, applySnapshot, workspaceBinding, gitIsRepository, gitWorkspaceRoot]);

  const runGitBusyAction = useCallback(
    async (
      busy: BusyAction,
      operation: (host: HostApi) => Promise<DesktopSnapshot>,
      formatError: (error: unknown) => string = describeError,
    ): Promise<boolean> => {
      if (!api) {
        return false;
      }
      setBusyAction(busy);
      try {
        const next = await operation(api);
        applySnapshot(next);
        setRuntimeError("");
        void refreshSessions();
        return true;
      } catch (error) {
        setRuntimeError(formatError(error));
        return false;
      } finally {
        setBusyAction("");
      }
    },
    [api, applySnapshot, refreshSessions, setBusyAction, setRuntimeError],
  );

  const commitChanges = useCallback(
    (request: CommitChangesRequest): Promise<boolean> =>
      runGitBusyAction("git", (host) => host.commitChanges(request)),
    [runGitBusyAction],
  );

  const submitGitChip = useCallback(
    (request: SubmitGitChipRequest): Promise<boolean> =>
      runGitBusyAction("send", (host) => host.submitGitChip(request)),
    [runGitBusyAction],
  );

  const setPendingGitBranch = useCallback(
    async (branch: string): Promise<boolean> => {
      if (!api) {
        return false;
      }
      try {
        const next = await api.setPendingGitBranch(branch);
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

  const setWorkLocation = useCallback(
    async (workLocation: WorkLocationKind): Promise<boolean> => {
      if (!api) {
        return false;
      }
      try {
        const next = await api.setWorkLocation(workLocation);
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

  const runCheckout = useCallback(
    async (
      operation: (host: HostApi) => Promise<DesktopSnapshot>,
    ): Promise<CheckoutGitBranchResult> => {
      if (!api) {
        return { ok: false, reason: "error" };
      }
      setBusyAction("git");
      try {
        const next = await operation(api);
        applySnapshot(next);
        setRuntimeError("");
        void refreshSessions();
        return { ok: true };
      } catch (error) {
        if (isCheckoutBlockedByLocalChanges(error)) {
          return { ok: false, reason: "local-changes" };
        }
        setRuntimeError(sanitizeGitErrorMessage(error));
        return { ok: false, reason: "error" };
      } finally {
        setBusyAction("");
      }
    },
    [api, applySnapshot, refreshSessions, setBusyAction, setRuntimeError],
  );

  const checkoutGitBranch = useCallback(
    (
      branch: string,
      options?: { discardLocalChanges?: boolean },
    ): Promise<CheckoutGitBranchResult> =>
      runCheckout((host) =>
        host.checkoutGitBranch({
          branch,
          discardLocalChanges: options?.discardLocalChanges === true,
        }),
      ),
    [runCheckout],
  );

  const checkoutPaneGitBranch = useCallback(
    (
      sessionId: string,
      branch: string,
      options?: { discardLocalChanges?: boolean },
    ): Promise<CheckoutGitBranchResult> =>
      runCheckout((host) =>
        host.checkoutPaneGitBranch({
          sessionId,
          branch,
          discardLocalChanges: options?.discardLocalChanges === true,
        }),
      ),
    [runCheckout],
  );

  const mergeWorktreeToMain = useCallback(
    (): Promise<boolean> =>
      runGitBusyAction("git", (host) => host.mergeWorktreeToMain(), sanitizeGitErrorMessage),
    [runGitBusyAction],
  );

  const pushGitBranch = useCallback(
    (): Promise<boolean> =>
      runGitBusyAction("git", (host) => host.pushGitBranch(), sanitizeGitErrorMessage),
    [runGitBusyAction],
  );

  const readGitWorkingTree = useCallback(async (): Promise<GitWorkingTreeSnapshot> => {
    if (!api) {
      return { isRepository: false, changes: [] };
    }
    return api.readGitWorkingTree();
  }, [api]);

  const readGitHistory = useCallback(
    async (request: ReadGitHistoryRequest = {}): Promise<GitHistorySnapshot> => {
      if (!api) {
        return { isRepository: false, commits: [], rows: [], hasMore: false, logCommits: [] };
      }
      return api.readGitHistory(request);
    },
    [api],
  );

  const readGitCommitMessage = useCallback(
    async (request: ReadGitCommitMessageRequest): Promise<GitCommitMessageSnapshot> => {
      if (!api) {
        return {
          isRepository: false,
          oid: "",
          subject: "",
          author: "",
          authoredAt: "",
          fullMessage: "",
        };
      }
      return api.readGitCommitMessage(request);
    },
    [api],
  );

  return {
    commitChanges,
    submitGitChip,
    setPendingGitBranch,
    setWorkLocation,
    checkoutGitBranch,
    checkoutPaneGitBranch,
    mergeWorktreeToMain,
    pushGitBranch,
    readGitWorkingTree,
    readGitHistory,
    readGitCommitMessage,
  };
}
