import { useCallback, useEffect, useState } from "react";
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
  const [taskMenuItems, setTaskMenuItems] = useState<DesktopTaskMenuItem[]>([]);

  useEffect(() => {
    if (!api || workspaceRoot === undefined) {
      return;
    }
    let cancelled = false;
    // Armed only at workspace activation or a trust allow, so this consumes an empty list
    // on watcher-driven updates and never re-triggers on tasks.json edits.
    const consumeFolderOpenTriggers = async () => {
      let keys: string[] = [];
      try {
        keys = await api.consumeFolderOpenTaskTriggers();
      } catch {
        return;
      }
      if (cancelled) {
        return;
      }
      for (const key of keys) {
        void runTaskByKey(key, { trigger: "folderOpen" });
      }
    };
    api
      .listTaskMenuItems()
      .then((items) => {
        if (!cancelled) {
          setTaskMenuItems(items);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setTaskMenuItems([]);
        }
      });
    void consumeFolderOpenTriggers();
    const unsubscribe = api.subscribeTasksUpdates((items) => {
      setTaskMenuItems(items);
      void consumeFolderOpenTriggers();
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
