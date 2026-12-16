import { useCallback, useEffect, useRef, useState } from "react";
import type { HostApi } from "@/host-api";
import { runTaskByKey } from "@/lib/task-run-service";
import type {
  CancelAutomationTriggerMenuRequest,
  DesktopAutomationDetail,
  DesktopAutomationListItem,
  DesktopCreateAutomationRequest,
  DesktopDreamOverviewItem,
  DesktopResolveTaskForRunResult,
  DesktopSnapshot,
  DesktopTaskMenuItem,
  DesktopUpdateAutomationRequest,
  ResolveAutomationTriggerMenuRequest,
  ValidateAutomationTriggerRequest,
} from "@spiritagent/api/types";
import { describeError, requireApi, withApi, type BusyAction } from "./helpers";

export interface UseAutomationRuntimeOptions {
  api: HostApi | null;
  workspaceRoot: string | undefined;
  applySnapshot: (next: DesktopSnapshot) => void;
  setBusyAction: (action: BusyAction) => void;
  setRuntimeError: (message: string) => void;
}

export function useAutomationRuntime({
  api,
  workspaceRoot,
  applySnapshot,
  setBusyAction,
  setRuntimeError,
}: UseAutomationRuntimeOptions) {
  const [taskMenuState, setTaskMenuState] = useState<{
    api: HostApi;
    workspaceRoot: string;
    items: DesktopTaskMenuItem[];
  } | null>(null);
  const inFlightFolderOpenConsumeRef = useRef<{
    api: HostApi;
    workspaceRoot: string;
    promise: Promise<string[]>;
  } | null>(null);

  const taskMenuItems =
    api &&
    workspaceRoot !== undefined &&
    taskMenuState?.api === api &&
    taskMenuState.workspaceRoot === workspaceRoot
      ? taskMenuState.items
      : [];

  useEffect(() => {
    if (!api || workspaceRoot === undefined) {
      return;
    }
    let cancelled = false;

    const runConsumedFolderOpenTriggers = (promise: Promise<string[]>) => {
      void promise.then((keys) => {
        if (cancelled) {
          return;
        }
        for (const key of keys) {
          void runTaskByKey(key, { trigger: "folderOpen" });
        }
      });
    };

    // Armed only at workspace activation or a trust allow, so this consumes an empty list
    // on watcher-driven updates and never re-triggers on tasks.json edits.
    const startConsumeFolderOpenTriggers = (): Promise<string[]> =>
      api.consumeFolderOpenTaskTriggers().catch(() => []);

    // Deduplicate the destructive one-shot initial consume across React StrictMode
    // mount -> unmount -> remount for the same (api, workspaceRoot) pair.
    const existingConsume = inFlightFolderOpenConsumeRef.current;
    const initialConsumePromise =
      existingConsume &&
      existingConsume.api === api &&
      existingConsume.workspaceRoot === workspaceRoot
        ? existingConsume.promise
        : (() => {
            const entry = {
              api,
              workspaceRoot,
              promise: startConsumeFolderOpenTriggers(),
            };
            inFlightFolderOpenConsumeRef.current = entry;
            void entry.promise.finally(() => {
              if (inFlightFolderOpenConsumeRef.current === entry) {
                inFlightFolderOpenConsumeRef.current = null;
              }
            });
            return entry.promise;
          })();

    api
      .listTaskMenuItems()
      .then((items) => {
        if (!cancelled) {
          setTaskMenuState({ api, workspaceRoot, items });
        }
      })
      .catch(() => {
        if (!cancelled) {
          setTaskMenuState({ api, workspaceRoot, items: [] });
        }
      });
    runConsumedFolderOpenTriggers(initialConsumePromise);
    const unsubscribe = api.subscribeTasksUpdates((items) => {
      if (cancelled) {
        return;
      }
      setTaskMenuState({ api, workspaceRoot, items });
      runConsumedFolderOpenTriggers(startConsumeFolderOpenTriggers());
    });
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [api, workspaceRoot]);

  const listDreamsOverview = useCallback(
    async (): Promise<DesktopDreamOverviewItem[]> =>
      withApi(api, Promise.resolve([]), (host) => host.listDreamsOverview()),
    [api],
  );

  const resolveAutomationTriggerMenu = useCallback(
    async (request: ResolveAutomationTriggerMenuRequest) =>
      requireApi(api, "Desktop host is not ready.").resolveAutomationTriggerMenu(request),
    [api],
  );

  const cancelAutomationTriggerMenu = useCallback(
    async (request: CancelAutomationTriggerMenuRequest) => {
      if (!api) {
        return;
      }
      return api.cancelAutomationTriggerMenu(request);
    },
    [api],
  );

  const validateAutomationTrigger = useCallback(
    async (request: ValidateAutomationTriggerRequest) => {
      const host = requireApi(api, "Desktop host is not ready.");
      try {
        const result = await host.validateAutomationTrigger(request);
        setRuntimeError("");
        return result;
      } catch (error) {
        const message = describeError(error);
        setRuntimeError(message);
        throw new Error(message, { cause: error });
      }
    },
    [api, setRuntimeError],
  );

  const listAutomations = useCallback(
    async (): Promise<DesktopAutomationListItem[]> =>
      withApi(api, Promise.resolve([]), (host) => host.listAutomations()),
    [api],
  );

  const resolveTaskForRun = useCallback(
    async (key: string): Promise<DesktopResolveTaskForRunResult> =>
      withApi(
        api,
        Promise.resolve<DesktopResolveTaskForRunResult>({ status: "unsupported" }),
        (host) => host.resolveTaskForRun(key),
      ),
    [api],
  );

  const resolveTaskByLabel = useCallback(
    async (label: string): Promise<DesktopResolveTaskForRunResult> =>
      withApi(
        api,
        Promise.resolve<DesktopResolveTaskForRunResult>({ status: "unsupported" }),
        (host) => host.resolveTaskByLabel(label),
      ),
    [api],
  );

  const getAutomation = useCallback(
    async (automationId: string): Promise<DesktopAutomationDetail | undefined> =>
      withApi(api, Promise.resolve(undefined), (host) => host.getAutomation(automationId)),
    [api],
  );

  const runAutomationMutation = useCallback(
    async (
      operation: (host: HostApi) => Promise<DesktopSnapshot>,
      options?: { rethrow?: boolean },
    ) => {
      if (!api) {
        return;
      }
      setBusyAction("automation");
      try {
        const next = await operation(api);
        applySnapshot(next);
        setRuntimeError("");
      } catch (error) {
        const message = describeError(error);
        setRuntimeError(message);
        if (options?.rethrow) {
          throw new Error(message, { cause: error });
        }
      } finally {
        setBusyAction("");
      }
    },
    [api, applySnapshot, setBusyAction, setRuntimeError],
  );

  const createAutomation = useCallback(
    (request: DesktopCreateAutomationRequest) =>
      runAutomationMutation((host) => host.createAutomation(request), { rethrow: true }),
    [runAutomationMutation],
  );

  const updateAutomation = useCallback(
    (automationId: string, patch: DesktopUpdateAutomationRequest) =>
      runAutomationMutation((host) => host.updateAutomation(automationId, patch), {
        rethrow: true,
      }),
    [runAutomationMutation],
  );

  const deleteAutomation = useCallback(
    (automationId: string) =>
      runAutomationMutation((host) => host.deleteAutomation(automationId), { rethrow: true }),
    [runAutomationMutation],
  );

  const setAutomationEnabled = useCallback(
    (automationId: string, enabled: boolean) =>
      runAutomationMutation((host) => host.setAutomationEnabled(automationId, enabled)),
    [runAutomationMutation],
  );

  return {
    taskMenuItems,
    listDreamsOverview,
    resolveAutomationTriggerMenu,
    cancelAutomationTriggerMenu,
    validateAutomationTrigger,
    listAutomations,
    resolveTaskForRun,
    resolveTaskByLabel,
    getAutomation,
    createAutomation,
    updateAutomation,
    deleteAutomation,
    setAutomationEnabled,
  };
}
