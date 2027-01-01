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

function makeSnapshot(options: { sessionId: string | null }): DesktopSnapshot {
  return {
    workspaceRoot: "/workspace",
    activeSession: options.sessionId ? { sessionId: options.sessionId } : null,
  } as unknown as DesktopSnapshot;
}

describe("useWorkspaceToolsController lifecycle", () => {
  test.each(["push", "conflict reply"] as const)(
    "a host close delivered by %s invalidates queued writes before React commits",
    async (delivery) => {
      const files = { kind: "built-in", builtInKind: "files", id: "files" } as const;
      const initial: DesktopWorkspaceToolsSnapshot = {
        windowId: "main",
        restoreReady: true,
        revision: 1,
        tabs: [
          files,
          {
            kind: "extension",
            id: "page",
            instanceId: "page",
            channelId: "channel",
            extensionId: "personal/demo",
            contributionId: "notes",
            scope: { kind: "window-shared" },
          },
        ],
        activeTabId: "page",
      };
      const first = Promise.withResolvers<DesktopWorkspaceToolsSnapshot>();
      const sync = vi
        .fn<DesktopRuntime["syncWorkspaceToolTabs"]>()
        .mockReturnValueOnce(first.promise)
        .mockImplementation(async ({ tabs, activeTabId, expectedRevision }) => ({
          ...initial,
          tabs,
          activeTabId,
          revision: expectedRevision + 1,
        }));
      let push!: (value: DesktopWorkspaceToolsSnapshot) => void;
      const runtime = {
        apiReady: true,
        hostKind: "electron",
        getWorkspaceToolTabs: async () => initial,
        subscribeWorkspaceToolTabsUpdates: (listener: typeof push) => {
          push = listener;
          return () => {};
        },
        syncWorkspaceToolTabs: sync,
      } as unknown as DesktopRuntime;
      let latest!: ProbeResult;
      const view = (sessionId: string) => (
        <WorkspaceToolsChromeProvider>
          <ControllerProbe
            runtime={runtime}
            snapshot={makeSnapshot({ sessionId })}
            onCapture={(value) => {
              latest = value;
            }}
          />
        </WorkspaceToolsChromeProvider>
      );
      const { rerender } = render(view("session-1"));
      await waitFor(() => expect(latest.controller.activeWorkspaceToolTabId).toBe("page"));
      rerender(view("session-2"));
      rerender(view("session-1"));
      expect(sync).not.toHaveBeenCalled();
      const beforeClose = latest.controller;
      act(() => latest.controller.setActiveWorkspaceToolTabId(files.id));
      act(() => latest.controller.openGitTab());
      expect(sync).toHaveBeenCalledTimes(1);
      const accepted = { ...initial, revision: 2, activeTabId: files.id };
      const closed = { ...accepted, revision: delivery === "push" ? 3 : 2, tabs: [files] };
      await act(async () => {
        if (delivery === "push") push(closed);
        first.resolve(delivery === "push" ? accepted : closed);
        // Drain the write queue while React still holds the previous render.
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      expect(latest.controller.workspaceToolTabs).toEqual([files]);
      expect(sync).toHaveBeenCalledTimes(1);
      // An event handler from the previous render can still hold the old array.
      act(() => beforeClose.setWorkspaceToolTabs(initial.tabs));
      rerender(view("session-2"));
      rerender(view("session-1"));
      expect(latest.controller.workspaceToolTabs).toEqual([files]);
      expect(sync).toHaveBeenCalledTimes(1);
      act(() => latest.controller.openGitTab());
      expect(sync).toHaveBeenLastCalledWith({
        expectedRevision: closed.revision,
        tabs: [files, expect.objectContaining({ builtInKind: "git" })],
        activeTabId: latest.controller.activeWorkspaceToolTabId,
      });
    },
  );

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

    const firstPersist = Promise.withResolvers<DesktopWorkspaceToolsSnapshot>();
    const secondPersist = Promise.withResolvers<DesktopWorkspaceToolsSnapshot>();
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

      const snapshot = makeSnapshot({ sessionId: "session-1" });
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

    const firstPersist = Promise.withResolvers<DesktopWorkspaceToolsSnapshot>();
    const secondPersist = Promise.withResolvers<DesktopWorkspaceToolsSnapshot>();
    let push!: (value: DesktopWorkspaceToolsSnapshot) => void;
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
      subscribeWorkspaceToolTabsUpdates: (listener: typeof push) => {
        push = listener;
        return () => {};
      },
      syncWorkspaceToolTabs,
      openExternalUrl: vi.fn(async () => {}),
      statHostTextFile: vi.fn(async () => ({ exists: false, isDirectory: false })),
    } as unknown as DesktopRuntime;

    const snapshot = makeSnapshot({ sessionId: "session-1" });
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

    act(() => {
      latest.controller.setWorkspaceToolTabs(tabsWithGit);
    });
    expect(syncWorkspaceToolTabs).toHaveBeenCalledTimes(1);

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

    const accepted = {
      windowId: "window-1",
      restoreReady: true,
      revision: 2,
      tabs: tabsWithGit,
      activeTabId: "files-1",
    };
    // A host echo can precede the reply and reconstruct fields in a different order.
    act(() =>
      push({
        ...accepted,
        tabs: [...initialTabs, { kind: "built-in", id: "git-1", builtInKind: "git" }],
      }),
    );
    await act(async () => {
      firstPersist.resolve(accepted);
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
