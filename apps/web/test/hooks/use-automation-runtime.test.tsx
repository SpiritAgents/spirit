/** @vitest-environment jsdom */

import "../components/setup";

import { act, render } from "@testing-library/react";
import { StrictMode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { runTaskByKeyMock } = vi.hoisted(() => ({
  runTaskByKeyMock: vi.fn(async () => {}),
}));

vi.mock("@/lib/task-run-service", () => ({
  runTaskByKey: runTaskByKeyMock,
}));

import { useAutomationRuntime } from "@/hooks/desktop-runtime/use-automation-runtime";
import type { HostApi } from "@/host-api";
import type { DesktopTaskMenuItem } from "@spiritagent/api/types";

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("useAutomationRuntime", () => {
  beforeEach(() => {
    runTaskByKeyMock.mockClear();
  });

  it("does not drop one-shot folderOpen task triggers under StrictMode double-mount", async () => {
    let armedKeys = ["workspace:build", "workspace:watch"];
    const firstConsume = createDeferred<string[]>();
    const consumeFolderOpenTaskTriggers = vi.fn(() => {
      if (armedKeys.length > 0) {
        const drained = armedKeys;
        armedKeys = [];
        void Promise.resolve(drained).then((keys) => {
          firstConsume.resolve(keys);
        });
        return firstConsume.promise;
      }
      return Promise.resolve([]);
    });

    const api = {
      listTaskMenuItems: vi.fn(async () => [] as DesktopTaskMenuItem[]),
      consumeFolderOpenTaskTriggers,
      subscribeTasksUpdates: vi.fn(() => () => {}),
    } as unknown as HostApi;

    function StrictHarness() {
      useAutomationRuntime({
        api,
        workspaceRoot: "/workspace/alpha",
        applySnapshot: vi.fn(),
        setBusyAction: vi.fn(),
        setRuntimeError: vi.fn(),
      });
      return null;
    }

    render(
      <StrictMode>
        <StrictHarness />
      </StrictMode>,
    );

    await act(async () => {
      await firstConsume.promise;
      await Promise.resolve();
    });

    expect(consumeFolderOpenTaskTriggers).toHaveBeenCalledTimes(1);
    expect(runTaskByKeyMock).toHaveBeenCalledTimes(2);
    expect(runTaskByKeyMock).toHaveBeenNthCalledWith(1, "workspace:build", {
      trigger: "folderOpen",
    });
    expect(runTaskByKeyMock).toHaveBeenNthCalledWith(2, "workspace:watch", {
      trigger: "folderOpen",
    });
  });

  it("skips running folderOpen triggers if unmounted before the consume request settles", async () => {
    const consumeDeferred = createDeferred<string[]>();
    const api = {
      listTaskMenuItems: vi.fn(async () => [] as DesktopTaskMenuItem[]),
      consumeFolderOpenTaskTriggers: vi.fn(() => consumeDeferred.promise),
      subscribeTasksUpdates: vi.fn(() => () => {}),
    } as unknown as HostApi;

    function Harness() {
      useAutomationRuntime({
        api,
        workspaceRoot: "/workspace/alpha",
        applySnapshot: vi.fn(),
        setBusyAction: vi.fn(),
        setRuntimeError: vi.fn(),
      });
      return null;
    }

    const rendered = render(<Harness />);
    rendered.unmount();

    await act(async () => {
      consumeDeferred.resolve(["workspace:build"]);
      await Promise.resolve();
    });

    expect(runTaskByKeyMock).not.toHaveBeenCalled();
  });

  it("clears stale taskMenuItems when workspaceRoot becomes undefined or changes", async () => {
    const alphaItems = [{ key: "alpha:test", label: "Test Alpha" }] as DesktopTaskMenuItem[];
    const betaItems = [{ key: "beta:lint", label: "Lint Beta" }] as DesktopTaskMenuItem[];
    const betaDeferred = createDeferred<DesktopTaskMenuItem[]>();
    let tasksListener: ((items: DesktopTaskMenuItem[]) => void) | undefined;

    const listTaskMenuItems = vi
      .fn<() => Promise<DesktopTaskMenuItem[]>>()
      .mockResolvedValueOnce(alphaItems)
      .mockReturnValueOnce(betaDeferred.promise);
    const consumeFolderOpenTaskTriggers = vi
      .fn<() => Promise<string[]>>()
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce(["alpha:trusted-run"])
      .mockResolvedValueOnce([]);

    const api = {
      listTaskMenuItems,
      consumeFolderOpenTaskTriggers,
      subscribeTasksUpdates: vi.fn((listener: (items: DesktopTaskMenuItem[]) => void) => {
        tasksListener = listener;
        return () => {
          tasksListener = undefined;
        };
      }),
    } as unknown as HostApi;

    let latestItems: DesktopTaskMenuItem[] = [];
    function Harness({ workspaceRoot }: { workspaceRoot: string | undefined }) {
      const runtime = useAutomationRuntime({
        api,
        workspaceRoot,
        applySnapshot: vi.fn(),
        setBusyAction: vi.fn(),
        setRuntimeError: vi.fn(),
      });
      latestItems = runtime.taskMenuItems;
      return null;
    }

    const { rerender } = render(<Harness workspaceRoot="/workspace/alpha" />);
    await act(async () => {
      await Promise.resolve();
    });
    expect(latestItems).toEqual(alphaItems);

    // Trust-allow update pushes tasks and arms a new folderOpen trigger.
    await act(async () => {
      tasksListener?.(alphaItems);
      await Promise.resolve();
    });
    expect(runTaskByKeyMock).toHaveBeenCalledWith("alpha:trusted-run", {
      trigger: "folderOpen",
    });

    // Clearing workspaceRoot immediately clears stale taskMenuItems.
    rerender(<Harness workspaceRoot={undefined} />);
    expect(latestItems).toEqual([]);

    // Switching to another workspace keeps taskMenuItems empty until the new list resolves.
    rerender(<Harness workspaceRoot="/workspace/beta" />);
    expect(latestItems).toEqual([]);

    await act(async () => {
      betaDeferred.resolve(betaItems);
      await Promise.resolve();
    });
    expect(latestItems).toEqual(betaItems);
  });
});
