/** @vitest-environment jsdom */

import "../components/setup";

import { act, render, waitFor } from "@testing-library/react";
import { describe, expect, test, vi } from "vitest";

import {
  WorkspaceToolsChromeProvider,
  useWorkspaceToolsChromeOpen,
} from "@/contexts/workspace-tools-chrome-context";
import type { DesktopRuntime } from "@/hooks/useDesktopRuntime";
import { useWorkspaceToolsController } from "@/hooks/useWorkspaceToolsController";
import type {
  DesktopSnapshot,
  DesktopWorkspaceToolTab,
  DesktopWorkspaceToolsSnapshot,
} from "@spiritagent/api/types";

type Deferred<T> = {
  promise: Promise<T>;
  resolve(value: T): void;
  reject(error: unknown): void;
};

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

type ProbeResult = {
  controller: ReturnType<typeof useWorkspaceToolsController>;
  toolsOpen: boolean;
};

function ControllerProbe({
  runtime,
  snapshot,
  onCapture,
}: {
  runtime: DesktopRuntime;
  snapshot: DesktopSnapshot | null;
  onCapture: (result: ProbeResult) => void;
}) {
  const controller = useWorkspaceToolsController({
    runtime,
    snapshot,
    activeSessionId: snapshot?.activeSession?.sessionId ?? null,
  });
  const toolsOpen = useWorkspaceToolsChromeOpen();
  onCapture({ controller, toolsOpen });
  return null;
}

function makeSnapshot(options: {
  sessionId: string | null;
  planExists: boolean;
  planModifiedAt?: number;
}): DesktopSnapshot {
  return {
    workspaceRoot: "/workspace",
    activeSession: options.sessionId ? { sessionId: options.sessionId } : null,
    plan: {
      path: options.planExists ? "/workspace/.spirit/plan.md" : "",
      exists: options.planExists,
      ...(options.planModifiedAt !== undefined ? { modifiedAtUnixMs: options.planModifiedAt } : {}),
    },
  } as unknown as DesktopSnapshot;
}

describe("useWorkspaceToolsController lifecycle", () => {
  test("does not falsely auto-open plan panel when switching from null session to a session with an existing plan, but opens on plan creation/update within a session", () => {
    const runtime = {
      apiReady: false,
      hostKind: "electron",
      webHostAuthRequired: false,
      getWorkspaceToolTabs: vi.fn(async () => ({
        revision: 1,
        tabs: [],
        activeTabId: "",
      })),
      subscribeWorkspaceToolTabsUpdates: vi.fn(() => () => {}),
      syncWorkspaceToolTabs: vi.fn(async () => ({
        revision: 2,
        tabs: [],
        activeTabId: "",
      })),
      openExternalUrl: vi.fn(async () => {}),
      statHostTextFile: vi.fn(async () => ({ exists: false, isDirectory: false })),
    } as unknown as DesktopRuntime;

    let latest!: ProbeResult;

    const { rerender } = render(
      <WorkspaceToolsChromeProvider>
        <ControllerProbe
          runtime={runtime}
          snapshot={makeSnapshot({ sessionId: null, planExists: false })}
          onCapture={(value) => {
            latest = value;
          }}
        />
      </WorkspaceToolsChromeProvider>,
    );

    expect(latest.toolsOpen).toBe(false);
    expect(latest.controller.workspaceFilesPlanRevealNonce).toBe(0);

    // Switching from null session to an existing session that already has a plan must NOT auto-open.
    rerender(
      <WorkspaceToolsChromeProvider>
        <ControllerProbe
          runtime={runtime}
          snapshot={makeSnapshot({ sessionId: "session-1", planExists: true, planModifiedAt: 100 })}
          onCapture={(value) => {
            latest = value;
          }}
        />
      </WorkspaceToolsChromeProvider>,
    );

    expect(latest.toolsOpen).toBe(false);
    expect(latest.controller.workspaceFilesPlanRevealNonce).toBe(0);

    // Modifying the plan within the same session DOES auto-open and bump reveal nonce.
    rerender(
      <WorkspaceToolsChromeProvider>
        <ControllerProbe
          runtime={runtime}
          snapshot={makeSnapshot({ sessionId: "session-1", planExists: true, planModifiedAt: 200 })}
          onCapture={(value) => {
            latest = value;
          }}
        />
      </WorkspaceToolsChromeProvider>,
    );

    expect(latest.toolsOpen).toBe(true);
    expect(latest.controller.workspaceFilesPlanRevealNonce).toBe(1);
  });

  test("gates tab persistence on runtimeApiReady and prevents a stale failed persist from clearing a newer signature", async () => {
    const initialTabs: DesktopWorkspaceToolTab[] = [
      { id: "files-1", kind: "built-in", builtInKind: "files" },
    ];
    const tabsWithGit: DesktopWorkspaceToolTab[] = [
      ...initialTabs,
      { id: "git-1", kind: "built-in", builtInKind: "git" },
    ];
    const tabsWithTerminal: DesktopWorkspaceToolTab[] = [
      ...tabsWithGit,
      { id: "terminal-1", kind: "built-in", builtInKind: "terminal" },
    ];

    const firstPersist = createDeferred<DesktopWorkspaceToolsSnapshot>();
    const secondPersist = createDeferred<DesktopWorkspaceToolsSnapshot>();
    const syncWorkspaceToolTabs = vi
      .fn<DesktopRuntime["syncWorkspaceToolTabs"]>()
      .mockReturnValueOnce(firstPersist.promise)
      .mockReturnValueOnce(secondPersist.promise);
    const consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    try {
      const runtime = {
        apiReady: true,
        hostKind: "electron",
        webHostAuthRequired: false,
        getWorkspaceToolTabs: vi.fn(async () => ({
          revision: 1,
          tabs: initialTabs,
          activeTabId: "files-1",
        })),
        subscribeWorkspaceToolTabsUpdates: vi.fn(() => () => {}),
        syncWorkspaceToolTabs,
        openExternalUrl: vi.fn(async () => {}),
        statHostTextFile: vi.fn(async () => ({ exists: false, isDirectory: false })),
      } as unknown as DesktopRuntime;

      const snapshot = makeSnapshot({ sessionId: "session-1", planExists: false });
      let latest!: ProbeResult;

      render(
        <WorkspaceToolsChromeProvider>
          <ControllerProbe
            runtime={runtime}
            snapshot={snapshot}
            onCapture={(value) => {
              latest = value;
            }}
          />
        </WorkspaceToolsChromeProvider>,
      );

      await waitFor(() => {
        expect(latest.controller.workspaceToolTabs).toHaveLength(1);
      });

      // Trigger first persist, then supersede it with a second persist while the first is in flight.
      act(() => {
        latest.controller.setWorkspaceToolTabs(tabsWithGit);
      });
      expect(syncWorkspaceToolTabs).toHaveBeenCalledTimes(1);

      act(() => {
        latest.controller.setWorkspaceToolTabs(tabsWithTerminal);
      });

      // Reject the superseded first persist; serialized queue proceeds to run the second persist.
      await act(async () => {
        firstPersist.reject(new Error("transient network error"));
        await Promise.resolve();
        await Promise.resolve();
      });

      await waitFor(() => {
        expect(syncWorkspaceToolTabs).toHaveBeenCalledTimes(2);
      });

      await act(async () => {
        secondPersist.resolve({
          windowId: "window-1",
          restoreReady: true,
          revision: 2,
          tabs: tabsWithTerminal,
          activeTabId: "files-1",
        });
        await secondPersist.promise;
      });

      // Re-setting identical tabs must remain deduplicated (stale failure did not wipe signature).
      act(() => {
        latest.controller.setWorkspaceToolTabs([...tabsWithTerminal]);
      });
      expect(syncWorkspaceToolTabs).toHaveBeenCalledTimes(2);
    } finally {
      consoleErrorSpy.mockRestore();
    }
  });

  test("does not drop a queued persist when a non-persistable tab change cancels it while an earlier persist is in flight", async () => {
    const initialTabs: DesktopWorkspaceToolTab[] = [
      { id: "files-1", kind: "built-in", builtInKind: "files" },
    ];
    const tabsWithGit: DesktopWorkspaceToolTab[] = [
      ...initialTabs,
      { id: "git-1", kind: "built-in", builtInKind: "git" },
    ];
    const tabsWithTerminal: DesktopWorkspaceToolTab[] = [
      ...tabsWithGit,
      { id: "terminal-1", kind: "built-in", builtInKind: "terminal" },
    ];

    const firstPersist = createDeferred<DesktopWorkspaceToolsSnapshot>();
    const secondPersist = createDeferred<DesktopWorkspaceToolsSnapshot>();
    const syncWorkspaceToolTabs = vi
      .fn<DesktopRuntime["syncWorkspaceToolTabs"]>()
      .mockReturnValueOnce(firstPersist.promise)
      .mockReturnValueOnce(secondPersist.promise);

    const runtime = {
      apiReady: true,
      hostKind: "electron",
      webHostAuthRequired: false,
      getWorkspaceToolTabs: vi.fn(async () => ({
        revision: 1,
        tabs: initialTabs,
        activeTabId: "files-1",
      })),
      subscribeWorkspaceToolTabsUpdates: vi.fn(() => () => {}),
      syncWorkspaceToolTabs,
      openExternalUrl: vi.fn(async () => {}),
      statHostTextFile: vi.fn(async () => ({ exists: false, isDirectory: false })),
    } as unknown as DesktopRuntime;

    const snapshot = makeSnapshot({ sessionId: "session-1", planExists: false });
    let latest!: ProbeResult;

    render(
      <WorkspaceToolsChromeProvider>
        <ControllerProbe
          runtime={runtime}
          snapshot={snapshot}
          onCapture={(value) => {
            latest = value;
          }}
        />
      </WorkspaceToolsChromeProvider>,
    );

    await waitFor(() => {
      expect(latest.controller.workspaceToolTabs).toHaveLength(1);
    });

    // Start first persist (in flight).
    act(() => {
      latest.controller.setWorkspaceToolTabs(tabsWithGit);
    });
    expect(syncWorkspaceToolTabs).toHaveBeenCalledTimes(1);

    // Queue a second persistable change behind the in-flight persist.
    act(() => {
      latest.controller.setWorkspaceToolTabs(tabsWithTerminal);
    });

    // Trigger a non-persistable MCP App tab change while the first persist is still in flight.
    // This cancels the queued effect run while keeping the persistable signature identical.
    act(() => {
      latest.controller.openMcpAppTab({
        instanceKey: "inst-1",
        appKey: "app-1",
        sessionKey: "session-1",
        tabTitle: "App",
      });
    });

    await act(async () => {
      firstPersist.resolve({
        windowId: "window-1",
        restoreReady: true,
        revision: 2,
        tabs: tabsWithGit,
        activeTabId: "files-1",
      });
      await firstPersist.promise;
    });

    await waitFor(() => {
      expect(syncWorkspaceToolTabs).toHaveBeenCalledTimes(2);
    });
    expect(syncWorkspaceToolTabs).toHaveBeenNthCalledWith(2, {
      expectedRevision: 2,
      tabs: tabsWithTerminal,
      activeTabId: "files-1",
    });

    await act(async () => {
      secondPersist.resolve({
        windowId: "window-1",
        restoreReady: true,
        revision: 3,
        tabs: tabsWithTerminal,
        activeTabId: "files-1",
      });
      await secondPersist.promise;
    });

    // Updating the MCP App tab keeps the persistable signature unchanged and must not trigger another write.
    act(() => {
      latest.controller.openMcpAppTab({
        instanceKey: "inst-1",
        appKey: "app-1",
        sessionKey: "session-1",
        tabTitle: "App Renamed",
      });
    });
    expect(syncWorkspaceToolTabs).toHaveBeenCalledTimes(2);
  });
});
