import { useCallback, useEffect, useRef, useState } from "react";
import type { HostApi } from "@/host-api";
import { runTaskByKey } from "@/lib/task-run-service";
import type {
  DesktopDreamOverviewItem,
  DesktopResolveTaskForRunResult,
  DesktopTaskMenuItem,
} from "@spiritagent/api/types";
import { withApi } from "./helpers";

export interface UseTasksRuntimeOptions {
  api: HostApi | null;
  workspaceRoot: string | undefined;
}

export function useTasksRuntime({ api, workspaceRoot }: UseTasksRuntimeOptions) {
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

  return {
    taskMenuItems,
    listDreamsOverview,
    resolveTaskForRun,
    resolveTaskByLabel,
  };
}
