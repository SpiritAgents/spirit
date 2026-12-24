/** @vitest-environment jsdom */

import { StrictMode, type ReactNode } from "react";
import { act, renderHook } from "@testing-library/react";
import { describe, expect, test, vi } from "vitest";

import type { DesktopRuntime } from "@/hooks/useDesktopRuntime";
import { useAppSurfaceNavigation } from "@/hooks/useAppSurfaceNavigation";
import type { DesktopNotificationTarget } from "@spiritagent/api/desktop-bridge";
import type { DesktopSnapshot, SessionListItem } from "@spiritagent/api/types";

const page = { extensionId: "demo/notes", contributionId: "notes" };
const noteExtension = {
  id: page.extensionId,
  displayName: "Notes",
  enabled: true,
  version: "1.0.0",
  supportedHosts: ["desktop"],
  desktopPages: [
    {
      id: page.contributionId,
      name: "Notes",
      path: "notes.html",
      icon: { type: "spirit", name: "file" },
    },
  ],
} satisfies DesktopSnapshot["extensionsList"][number];

function makeSnapshot(
  sessionId: string,
  options?: {
    hasMessages?: boolean;
    extensionsList?: DesktopSnapshot["extensionsList"];
  },
): DesktopSnapshot {
  const hasMessages = options?.hasMessages ?? true;
  return {
    activeSession: { sessionId, displayName: sessionId },
    conversation: {
      messages: hasMessages ? ([{ id: "m1", role: "user", text: "hi" }] as never[]) : [],
    },
    extensionsList: options?.extensionsList ?? [noteExtension],
    workspaceBinding: "project",
    workspaceRoot: "/workspace",
  } as unknown as DesktopSnapshot;
}

function makeRuntime(overrides?: Partial<DesktopRuntime>): DesktopRuntime {
  return {
    busyAction: "",
    sessions: [] as SessionListItem[],
    sessionsLoadError: false,
    openSession: vi.fn(async () => true),
    resetSession: vi.fn(async () => true),
    switchWorkspaceRoot: vi.fn(async () => true),
    ...overrides,
  } as unknown as DesktopRuntime;
}

function renderPageNavigation(
  runtime: DesktopRuntime,
  initialSnapshot: DesktopSnapshot | null,
  onEnterNewThread?: () => void,
) {
  return renderHook(
    (snapshot: DesktopSnapshot | null) =>
      useAppSurfaceNavigation({
        runtime,
        snapshot,
        sessionMessages: snapshot?.conversation.messages ?? [],
        subagentViewActive: false,
        compactionDemoActive: false,
        longConversationListDemoActive: false,
        approvalPreviewDemoActive: false,
        toolCardPreviewDemoActive: false,
        onEnterNewThread,
      }),
    { initialProps: initialSnapshot },
  );
}

describe("useAppSurfaceNavigation history", () => {
  test("notification clicks enter the requested page or session once the renderer is ready", async () => {
    const runtime = makeRuntime();
    let open: ((target: DesktopNotificationTarget) => void) | undefined;
    const subscribeNotificationOpen = vi.fn(
      (listener: (target: DesktopNotificationTarget) => void) => {
        open = listener;
        return () => {
          open = undefined;
        };
      },
    );
    vi.stubGlobal("spiritDesktop", { subscribeNotificationOpen });
    try {
      const { result, rerender, unmount } = renderPageNavigation(runtime, null);
      expect(subscribeNotificationOpen).not.toHaveBeenCalled();
      rerender(makeSnapshot("session-a"));
      act(() => open?.({ kind: "page", ...page, route: "note-1" }));
      expect(result.current.pageRoute).toBe("note-1");
      expect(result.current.activeSurface).toBe("extension-page");
      await act(async () => open?.({ kind: "session", sessionId: "session-b" }));
      rerender(makeSnapshot("session-b"));
      expect(result.current.activeSurface).toBe("conversation");
      act(() => result.current.handleOpenMarketplace());
      act(() => result.current.handleOpenSettings());
      act(() => open?.({ kind: "session", sessionId: "session-b" }));
      expect(result.current.activeSurface).toBe("conversation");
      expect(runtime.openSession).toHaveBeenCalledExactlyOnceWith("session-b");
      expect(subscribeNotificationOpen).toHaveBeenCalledOnce();
      unmount();
      expect(open).toBeUndefined();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test("records full-granularity page switches and steps back/forward without forcing sidebar open", async () => {
    const openSession = vi.fn(async () => true);
    const openSidebar = vi.fn();
    let currentSnapshot = makeSnapshot("session-a");
    let currentRuntime = makeRuntime({
      openSession,
      sessions: [
        { sessionId: "session-a" } as SessionListItem,
        { sessionId: "session-b" } as SessionListItem,
      ],
    });

    const { result, rerender } = renderHook(
      ({ snapshot, runtime }: { snapshot: DesktopSnapshot; runtime: DesktopRuntime }) =>
        useAppSurfaceNavigation({
          runtime,
          snapshot,
          activeSessionId: snapshot.activeSession?.sessionId ?? null,
          sessionMessages: snapshot.conversation.messages,
          subagentViewActive: false,
          compactionDemoActive: false,
          longConversationListDemoActive: false,
          approvalPreviewDemoActive: false,
          toolCardPreviewDemoActive: false,
        }),
      { initialProps: { snapshot: currentSnapshot, runtime: currentRuntime } },
    );

    result.current.threadSidebarChromeApiRef.current = {
      openSidebar,
      revealPage: vi.fn(),
      toggle: vi.fn(),
    };

    expect(result.current.canGoBack).toBe(false);
    expect(result.current.canGoForward).toBe(false);

    // Each route is independently addressable across marketplace and settings visits.
    act(() => {
      result.current.handleOpenExtensionPage(page);
    });
    expect(result.current.activeSurface).toBe("extension-page");
    expect(result.current.canGoBack).toBe(true);

    act(() => {
      result.current.handleNavigateExtensionPage("note-1");
    });
    expect(result.current.activeSurface).toBe("extension-page");
    expect(result.current.pageRoute).toBe("note-1");

    act(() => {
      result.current.handleOpenMarketplace();
    });
    expect(result.current.activeSurface).toBe("marketplace");
    expect(result.current.selectedMarketplaceExtensionId).toBeNull();

    act(() => {
      result.current.handleOpenMarketplaceDetail("ext-1");
    });
    expect(result.current.selectedMarketplaceExtensionId).toBe("ext-1");

    act(() => {
      result.current.handleOpenSettings();
    });
    expect(result.current.activeSurface).toBe("settings");
    expect(result.current.settingsTab).toBe("models");

    act(() => {
      result.current.handleSettingsTabChange("appearance");
    });
    expect(result.current.settingsTab).toBe("appearance");

    openSidebar.mockClear();

    act(() => {
      expect(result.current.goBack()).toBe(true);
    });
    expect(result.current.activeSurface).toBe("settings");
    expect(result.current.settingsTab).toBe("models");
    expect(result.current.canGoForward).toBe(true);

    act(() => {
      expect(result.current.goBack()).toBe(true);
    });
    expect(result.current.activeSurface).toBe("marketplace");
    expect(result.current.selectedMarketplaceExtensionId).toBe("ext-1");

    act(() => {
      expect(result.current.goBack()).toBe(true);
    });
    expect(result.current.activeSurface).toBe("marketplace");
    expect(result.current.selectedMarketplaceExtensionId).toBeNull();

    act(() => {
      expect(result.current.goBack()).toBe(true);
    });
    expect(result.current.activeSurface).toBe("extension-page");
    expect(result.current.pageRoute).toBe("note-1");

    act(() => {
      expect(result.current.goBack()).toBe(true);
    });
    expect(result.current.activeSurface).toBe("extension-page");
    expect(result.current.pageRoute).toBe("");

    act(() => {
      expect(result.current.goBack()).toBe(true);
    });
    expect(result.current.activeSurface).toBe("conversation");
    expect(result.current.canGoBack).toBe(false);
    expect(result.current.goBack()).toBe(false);

    expect(openSidebar).not.toHaveBeenCalled();

    act(() => {
      expect(result.current.goForward()).toBe(true);
      expect(result.current.goForward()).toBe(true);
    });
    expect(result.current.activeSurface).toBe("extension-page");
    expect(result.current.pageRoute).toBe("note-1");

    rerender({ snapshot: currentSnapshot, runtime: currentRuntime });
    expect(result.current.activeSurface).toBe("extension-page");
  });

  test.each([
    { replace: false, back: false },
    { replace: true, back: false },
    { replace: false, back: true },
    { replace: true, back: true },
  ])(
    "returning from page detail supersedes a slow session navigation (replace $replace, back $back)",
    async ({ replace, back }) => {
      const pending = Promise.withResolvers<boolean>();
      const runtime = makeRuntime({ openSession: vi.fn(() => pending.promise) });
      const { result, rerender } = renderPageNavigation(runtime, makeSnapshot("session-a"));
      act(() => result.current.handleOpenExtensionPage({ ...page, route: "note-1" }));
      if (back) {
        rerender(makeSnapshot("session-b"));
        act(() => {
          result.current.goBack();
        });
      } else {
        act(() => result.current.beginSessionNavigation("session-b"));
      }
      expect(runtime.openSession).toHaveBeenCalledOnce();
      act(() => result.current.handleNavigateExtensionPage("", replace));
      await act(async () => pending.resolve(true));
      rerender(makeSnapshot(back ? "session-a" : "session-b"));
      expect(result.current.activeSurface).toBe("extension-page");
      expect(result.current.pageRoute).toBe("");
      expect(result.current.canGoBack).toBe(true);
      expect(result.current.canGoForward).toBe(false);
      if (!replace) {
        act(() => {
          result.current.goBack();
        });
        expect(result.current.pageRoute).toBe("note-1");
      }
    },
  );

  test("preserves forward history when traversing back to another session asynchronously", async () => {
    let resolveOpen: ((opened: boolean) => void) | null = null;
    const openSession = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          resolveOpen = resolve;
        }),
    );

    const sessions = [
      { sessionId: "session-a" } as SessionListItem,
      { sessionId: "session-b" } as SessionListItem,
    ];
    let snapshot = makeSnapshot("session-a");
    const runtime = makeRuntime({ openSession, sessions });

    const { result, rerender } = renderHook(
      ({ snap }: { snap: DesktopSnapshot }) =>
        useAppSurfaceNavigation({
          runtime,
          snapshot: snap,
          activeSessionId: snap.activeSession?.sessionId ?? null,
          sessionMessages: snap.conversation.messages,
          subagentViewActive: false,
          compactionDemoActive: false,
          longConversationListDemoActive: false,
          approvalPreviewDemoActive: false,
          toolCardPreviewDemoActive: false,
        }),
      { initialProps: { snap: snapshot } },
    );

    act(() => {
      result.current.beginSessionNavigation("session-b");
    });
    snapshot = makeSnapshot("session-b");
    await act(async () => {
      resolveOpen?.(true);
      await Promise.resolve();
    });
    rerender({ snap: snapshot });
    expect(result.current.canGoBack).toBe(true);
    expect(result.current.canGoForward).toBe(false);

    act(() => {
      expect(result.current.goBack()).toBe(true);
    });
    expect(openSession).toHaveBeenLastCalledWith("session-a");
    expect(result.current.canGoBack).toBe(false);
    expect(result.current.canGoForward).toBe(true);

    snapshot = makeSnapshot("session-a");
    await act(async () => {
      resolveOpen?.(true);
      await Promise.resolve();
    });
    rerender({ snap: snapshot });
    expect(result.current.canGoBack).toBe(false);
    expect(result.current.canGoForward).toBe(true);
  });

  test("prunes deleted sessions from history and updates canGoBack immediately", async () => {
    const openSession = vi.fn(async () => true);
    let snapshot = makeSnapshot("session-a");
    let runtime = makeRuntime({
      openSession,
      sessions: [
        { sessionId: "session-a" } as SessionListItem,
        { sessionId: "session-b" } as SessionListItem,
      ],
    });

    const { result, rerender } = renderHook(
      ({ snap, rt }: { snap: DesktopSnapshot; rt: DesktopRuntime }) =>
        useAppSurfaceNavigation({
          runtime: rt,
          snapshot: snap,
          activeSessionId: snap.activeSession?.sessionId ?? null,
          sessionMessages: snap.conversation.messages,
          subagentViewActive: false,
          compactionDemoActive: false,
          longConversationListDemoActive: false,
          approvalPreviewDemoActive: false,
          toolCardPreviewDemoActive: false,
        }),
      { initialProps: { snap: snapshot, rt: runtime } },
    );

    act(() => {
      result.current.beginSessionNavigation("session-b");
    });
    snapshot = makeSnapshot("session-b");
    await act(async () => {
      await Promise.resolve();
    });
    rerender({ snap: snapshot, rt: runtime });
    expect(result.current.canGoBack).toBe(true);

    runtime = makeRuntime({
      openSession,
      sessions: [{ sessionId: "session-b" } as SessionListItem],
    });
    rerender({ snap: snapshot, rt: runtime });
    expect(result.current.canGoBack).toBe(false);
  });

  test("promotes New Thread entry in place when first message creates a persisted session", () => {
    const runtime = makeRuntime({ sessions: [] });
    const emptySnapshot = makeSnapshot("draft-1", { hasMessages: false });

    const { result, rerender } = renderHook(
      ({ snap }: { snap: DesktopSnapshot }) =>
        useAppSurfaceNavigation({
          runtime,
          snapshot: snap,
          activeSessionId: snap.activeSession?.sessionId ?? null,
          sessionMessages: snap.conversation.messages,
          subagentViewActive: false,
          compactionDemoActive: false,
          longConversationListDemoActive: false,
          approvalPreviewDemoActive: false,
          toolCardPreviewDemoActive: false,
        }),
      { initialProps: { snap: emptySnapshot } },
    );

    expect(result.current.canGoBack).toBe(false);

    // First message lands -> persisted session "draft-1" replaces null in-place without pushing
    const materializedSnapshot = makeSnapshot("draft-1", { hasMessages: true });
    rerender({ snap: materializedSnapshot });
    expect(result.current.canGoBack).toBe(false);
    expect(result.current.canGoForward).toBe(false);
  });

  test("pushes instead of overwriting when externally switching from New Thread to an existing session", () => {
    const resetSession = vi.fn(async () => true);
    const runtime = makeRuntime({
      resetSession,
      sessions: [{ sessionId: "session-existing" } as SessionListItem],
    });
    const emptySnapshot = makeSnapshot("draft-1", { hasMessages: false });

    const { result, rerender } = renderHook(
      ({ snap }: { snap: DesktopSnapshot }) =>
        useAppSurfaceNavigation({
          runtime,
          snapshot: snap,
          activeSessionId: snap.activeSession?.sessionId ?? null,
          sessionMessages: snap.conversation.messages,
          subagentViewActive: false,
          compactionDemoActive: false,
          longConversationListDemoActive: false,
          approvalPreviewDemoActive: false,
          toolCardPreviewDemoActive: false,
        }),
      { initialProps: { snap: emptySnapshot } },
    );

    expect(result.current.canGoBack).toBe(false);

    // External switch (e.g. split pane focus or session chip) lands on another session ID
    const existingSnapshot = makeSnapshot("session-existing", { hasMessages: true });
    rerender({ snap: existingSnapshot });
    expect(result.current.canGoBack).toBe(true);
    expect(result.current.canGoForward).toBe(false);

    act(() => {
      expect(result.current.goBack()).toBe(true);
    });
    expect(resetSession).toHaveBeenCalledTimes(1);
    expect(result.current.canGoBack).toBe(false);
    expect(result.current.canGoForward).toBe(true);
  });

  test("supersedes in-flight session load on rapid Back -> Forward without yanking or pruning history", async () => {
    const pendingResolvers: Array<(opened: boolean) => void> = [];
    const openSession = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          pendingResolvers.push(resolve);
        }),
    );
    const sessions = [
      { sessionId: "session-a" } as SessionListItem,
      { sessionId: "session-b" } as SessionListItem,
    ];
    let snapshot = makeSnapshot("session-a");
    let runtime = makeRuntime({ openSession, sessions });

    const { result, rerender } = renderHook(
      ({ snap, rt }: { snap: DesktopSnapshot; rt: DesktopRuntime }) =>
        useAppSurfaceNavigation({
          runtime: rt,
          snapshot: snap,
          activeSessionId: snap.activeSession?.sessionId ?? null,
          sessionMessages: snap.conversation.messages,
          subagentViewActive: false,
          compactionDemoActive: false,
          longConversationListDemoActive: false,
          approvalPreviewDemoActive: false,
          toolCardPreviewDemoActive: false,
        }),
      { initialProps: { snap: snapshot, rt: runtime } },
    );

    act(() => {
      result.current.beginSessionNavigation("session-b");
    });
    snapshot = makeSnapshot("session-b");
    await act(async () => {
      pendingResolvers.shift()?.(true);
      await Promise.resolve();
    });
    rerender({ snap: snapshot, rt: runtime });
    expect(result.current.canGoBack).toBe(true);

    // Rapid Back to session-a (starts openSession("session-a")) then Forward back to session-b before it resolves
    act(() => {
      expect(result.current.goBack()).toBe(true);
    });
    expect(openSession).toHaveBeenLastCalledWith("session-a");

    runtime = makeRuntime({ openSession, sessions, busyAction: "session" });
    rerender({ snap: snapshot, rt: runtime });

    act(() => {
      expect(result.current.goForward()).toBe(true);
    });
    // Must re-invoke openSession("session-b") to bump navGeneration and supersede session-a
    expect(openSession).toHaveBeenLastCalledWith("session-b");
    expect(result.current.canGoBack).toBe(true);
    expect(result.current.canGoForward).toBe(false);

    await act(async () => {
      pendingResolvers.shift()?.(false);
      pendingResolvers.shift()?.(true);
      await Promise.resolve();
    });
    runtime = makeRuntime({ openSession, sessions, busyAction: "" });
    rerender({ snap: snapshot, rt: runtime });
    expect(result.current.activeSurface).toBe("conversation");
    expect(result.current.canGoBack).toBe(true);
    expect(result.current.canGoForward).toBe(false);
  });

  test("supersedes in-flight resetSession on rapid Back and supersedes in-flight openSession on Forward to New Thread", async () => {
    const resetResolvers: Array<(ok: boolean) => void> = [];
    const openResolvers: Array<(opened: boolean) => void> = [];
    const resetSession = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          resetResolvers.push(resolve);
        }),
    );
    const openSession = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          openResolvers.push(resolve);
        }),
    );
    const sessions = [{ sessionId: "session-a" } as SessionListItem];
    const snapshot = makeSnapshot("session-a");
    let runtime = makeRuntime({ openSession, resetSession, sessions });

    const { result, rerender } = renderHook(
      ({ snap, rt }: { snap: DesktopSnapshot; rt: DesktopRuntime }) =>
        useAppSurfaceNavigation({
          runtime: rt,
          snapshot: snap,
          activeSessionId: snap.activeSession?.sessionId ?? null,
          sessionMessages: snap.conversation.messages,
          subagentViewActive: false,
          compactionDemoActive: false,
          longConversationListDemoActive: false,
          approvalPreviewDemoActive: false,
          toolCardPreviewDemoActive: false,
        }),
      { initialProps: { snap: snapshot, rt: runtime } },
    );

    // Build history [conv(session-a), conv(null)] by completing New Thread
    act(() => {
      result.current.handleNewThread();
    });
    expect(resetSession).toHaveBeenCalledTimes(1);
    expect(result.current.canGoBack).toBe(false);

    const emptySnap = makeSnapshot("draft-2", { hasMessages: false });
    await act(async () => {
      resetResolvers.shift()?.(true);
      await Promise.resolve();
    });
    rerender({ snap: emptySnap, rt: runtime });
    expect(result.current.canGoBack).toBe(true);
    expect(result.current.canGoForward).toBe(false);

    // History is [conv(session-a), conv(null)] at index 1; goBack -> session-a (in flight) -> goForward -> conv(null)
    act(() => {
      expect(result.current.goBack()).toBe(true);
    });
    expect(openSession).toHaveBeenLastCalledWith("session-a");
    resetSession.mockClear();

    act(() => {
      expect(result.current.goForward()).toBe(true);
    });
    // Must invoke resetSession() even though currentConversationSessionId is already null, to supersede in-flight openSession
    expect(resetSession).toHaveBeenCalledTimes(1);
    await act(async () => {
      openResolvers.shift()?.(false);
      resetResolvers.shift()?.(true);
      await Promise.resolve();
    });
    expect(result.current.canGoBack).toBe(true);
    expect(result.current.canGoForward).toBe(false);

    // Symmetrically: settle on session-a, goForward -> conv(null) (resetSession in flight), then immediately goBack -> session-a
    act(() => {
      expect(result.current.goBack()).toBe(true);
    });
    await act(async () => {
      openResolvers.shift()?.(true);
      await Promise.resolve();
    });
    rerender({ snap: snapshot, rt: runtime });
    expect(result.current.canGoBack).toBe(false);
    expect(result.current.canGoForward).toBe(true);

    act(() => {
      expect(result.current.goForward()).toBe(true);
    });
    runtime = makeRuntime({ openSession, resetSession, sessions, busyAction: "reset" });
    rerender({ snap: snapshot, rt: runtime });

    openSession.mockClear();
    act(() => {
      expect(result.current.goBack()).toBe(true);
    });
    expect(openSession).toHaveBeenLastCalledWith("session-a");
    await act(async () => {
      resetResolvers.shift()?.(false);
      openResolvers.shift()?.(true);
      await Promise.resolve();
    });
    runtime = makeRuntime({ openSession, resetSession, sessions, busyAction: "" });
    rerender({ snap: snapshot, rt: runtime });
    expect(result.current.canGoBack).toBe(false);
    expect(result.current.canGoForward).toBe(true);
  });

  test("does not record a phantom New Thread entry when workspace switch or resetSession fails", async () => {
    const switchWorkspaceRoot = vi.fn(async () => false);
    const resetSession = vi.fn(async () => false);
    const sessions = [{ sessionId: "session-a" } as SessionListItem];
    const snapshot = makeSnapshot("session-a");
    const runtime = makeRuntime({ switchWorkspaceRoot, resetSession, sessions });

    const { result } = renderHook(() =>
      useAppSurfaceNavigation({
        runtime,
        snapshot,
        activeSessionId: snapshot.activeSession?.sessionId ?? null,
        sessionMessages: snapshot.conversation.messages,
        subagentViewActive: false,
        compactionDemoActive: false,
        longConversationListDemoActive: false,
        approvalPreviewDemoActive: false,
        toolCardPreviewDemoActive: false,
      }),
    );

    await act(async () => {
      await result.current.handleNewThreadInWorkspace("/other-workspace");
    });
    expect(switchWorkspaceRoot).toHaveBeenCalledWith("/other-workspace");
    expect(resetSession).not.toHaveBeenCalled();
    expect(result.current.canGoBack).toBe(false);
    expect(result.current.canGoForward).toBe(false);

    await act(async () => {
      result.current.handleNewThread();
      await Promise.resolve();
    });
    expect(resetSession).toHaveBeenCalledTimes(1);
    expect(result.current.canGoBack).toBe(false);
    expect(result.current.canGoForward).toBe(false);
  });

  test("a new thread keeps the current page on screen until the host returns it", async () => {
    const pending = Promise.withResolvers<boolean>();
    const runtime = makeRuntime({ resetSession: vi.fn(() => pending.promise) });
    const onEnterNewThread = vi.fn();
    const { result, rerender } = renderPageNavigation(
      runtime,
      makeSnapshot("session-a"),
      onEnterNewThread,
    );
    act(() => result.current.handleOpenMarketplace());
    act(() => result.current.handleNewThread());
    expect(result.current.activeSurface).toBe("marketplace");
    expect(result.current.isEmptySession).toBe(false);
    expect(result.current.composerFocusRequestId).toBe(0);
    expect(onEnterNewThread).not.toHaveBeenCalled();

    rerender(makeSnapshot("draft", { hasMessages: false }));
    await act(async () => pending.resolve(true));
    expect(result.current.activeSurface).toBe("conversation");
    expect(result.current.isEmptySession).toBe(true);
    expect(result.current.composerFocusRequestId).toBe(1);
    expect(onEnterNewThread).toHaveBeenCalledOnce();
  });

  test("a new thread that lands late does not pull the user off a page opened meanwhile", async () => {
    const pending = Promise.withResolvers<boolean>();
    const runtime = makeRuntime({ resetSession: vi.fn(() => pending.promise) });
    const { result, rerender } = renderPageNavigation(runtime, makeSnapshot("session-a"));
    act(() => result.current.handleNewThread());
    act(() => result.current.handleOpenSettings());
    rerender(makeSnapshot("draft", { hasMessages: false }));
    await act(async () => pending.resolve(true));
    expect(result.current.activeSurface).toBe("settings");
  });

  test("returning to New Thread through history restores the cursor when the host fails", async () => {
    let resetOk = true;
    const runtime = makeRuntime({ resetSession: vi.fn(async () => resetOk) });
    const { result, rerender } = renderPageNavigation(
      runtime,
      makeSnapshot("draft", { hasMessages: false }),
    );
    rerender(makeSnapshot("session-a"));
    act(() => result.current.handleOpenMarketplace());
    rerender(makeSnapshot("session-b"));
    await act(async () => void result.current.goBack());
    rerender(makeSnapshot("session-a"));
    expect(result.current.activeSurface).toBe("conversation");

    resetOk = false;
    await act(async () => void result.current.goBack());
    expect(runtime.resetSession).toHaveBeenCalledOnce();
    expect(result.current.canGoBack).toBe(true);
    expect(result.current.canGoForward).toBe(true);
    resetOk = true;
    await act(async () => void result.current.goBack());
    expect(runtime.resetSession).toHaveBeenCalledTimes(2);
    expect(result.current.canGoBack).toBe(false);
  });

  test("keeps history pointer anchored on Settings when goBack openSession fails", async () => {
    let openResult = true;
    const openSession = vi.fn(async () => openResult);
    const sessions = [
      { sessionId: "session-a" } as SessionListItem,
      { sessionId: "session-b" } as SessionListItem,
    ];
    let snapshot = makeSnapshot("session-a");
    const runtime = makeRuntime({ openSession, sessions });

    const { result, rerender } = renderHook(
      ({ snap }: { snap: DesktopSnapshot }) =>
        useAppSurfaceNavigation({
          runtime,
          snapshot: snap,
          activeSessionId: snap.activeSession?.sessionId ?? null,
          sessionMessages: snap.conversation.messages,
          subagentViewActive: false,
          compactionDemoActive: false,
          longConversationListDemoActive: false,
          approvalPreviewDemoActive: false,
          toolCardPreviewDemoActive: false,
        }),
      { initialProps: { snap: snapshot } },
    );

    // Build history: [conv(session-a), conv(session-b), settings(models)]
    act(() => {
      result.current.beginSessionNavigation("session-b");
    });
    snapshot = makeSnapshot("session-b");
    await act(async () => {
      await Promise.resolve();
    });
    rerender({ snap: snapshot });

    act(() => {
      result.current.handleOpenSettings();
    });
    expect(result.current.activeSurface).toBe("settings");

    // Simulate snapshot switching away from session-b so goBack triggers openSession("session-b"), which fails
    snapshot = makeSnapshot("session-c");
    rerender({ snap: snapshot });
    openResult = false;

    await act(async () => {
      expect(result.current.goBack()).toBe(true);
      await Promise.resolve();
    });

    expect(result.current.activeSurface).toBe("settings");
    expect(result.current.canGoBack).toBe(true);
    expect(result.current.canGoForward).toBe(false);

    openResult = true;
    openSession.mockClear();
    await act(async () => {
      expect(result.current.goBack()).toBe(true);
      await Promise.resolve();
    });
    expect(openSession).toHaveBeenCalledWith("session-a");
    expect(result.current.activeSurface).toBe("conversation");
    expect(result.current.canGoBack).toBe(false);
    expect(result.current.canGoForward).toBe(true);
  });

  test("preserves history when sessionsLoadError is true and re-seeds when pruning empties history", async () => {
    const openSession = vi.fn(async () => true);
    let snapshot = makeSnapshot("session-a");
    let runtime = makeRuntime({
      openSession,
      sessions: [
        { sessionId: "session-a" } as SessionListItem,
        { sessionId: "session-b" } as SessionListItem,
      ],
      sessionsLoadError: false,
    });

    const { result, rerender } = renderHook(
      ({ snap, rt }: { snap: DesktopSnapshot; rt: DesktopRuntime }) =>
        useAppSurfaceNavigation({
          runtime: rt,
          snapshot: snap,
          activeSessionId: snap.activeSession?.sessionId ?? null,
          sessionMessages: snap.conversation.messages,
          subagentViewActive: false,
          compactionDemoActive: false,
          longConversationListDemoActive: false,
          approvalPreviewDemoActive: false,
          toolCardPreviewDemoActive: false,
        }),
      { initialProps: { snap: snapshot, rt: runtime } },
    );

    act(() => {
      result.current.beginSessionNavigation("session-b");
    });
    snapshot = makeSnapshot("session-b");
    await act(async () => {
      await Promise.resolve();
    });
    rerender({ snap: snapshot, rt: runtime });
    expect(result.current.canGoBack).toBe(true);

    // Transient listSessions() failure sets sessions=[] and sessionsLoadError=true -> history must stay intact
    runtime = makeRuntime({
      openSession,
      sessions: [],
      sessionsLoadError: true,
    });
    rerender({ snap: snapshot, rt: runtime });
    expect(result.current.canGoBack).toBe(true);

    // Real deletion of all sessions (sessionsLoadError=false, sessions=[]) prunes history to empty and re-seeds current surface
    snapshot = makeSnapshot("draft-fresh", { hasMessages: false });
    runtime = makeRuntime({
      openSession,
      sessions: [],
      sessionsLoadError: false,
    });
    rerender({ snap: snapshot, rt: runtime });
    expect(result.current.canGoBack).toBe(false);
    expect(result.current.canGoForward).toBe(false);

    // Because current surface was immediately re-seeded, navigating away enables Back immediately
    act(() => {
      result.current.handleOpenSettings();
    });
    expect(result.current.activeSurface).toBe("settings");
    expect(result.current.canGoBack).toBe(true);
  });

  test("increments composerFocusRequestId on explicit new-thread actions and history return to New Thread", async () => {
    const resetSession = vi.fn(async () => true);
    const openSession = vi.fn(async () => true);
    const switchWorkspaceRoot = vi.fn(async () => true);
    const sessions = [{ sessionId: "session-a" } as SessionListItem];
    let snapshot = makeSnapshot("draft-1", { hasMessages: false });
    const runtime = makeRuntime({
      resetSession,
      openSession,
      switchWorkspaceRoot,
      sessions,
    });

    const { result, rerender } = renderHook(
      ({ snap }: { snap: DesktopSnapshot }) =>
        useAppSurfaceNavigation({
          runtime,
          snapshot: snap,
          activeSessionId: snap.activeSession?.sessionId ?? null,
          sessionMessages: snap.conversation.messages,
          subagentViewActive: false,
          compactionDemoActive: false,
          longConversationListDemoActive: false,
          approvalPreviewDemoActive: false,
          toolCardPreviewDemoActive: false,
        }),
      { initialProps: { snap: snapshot } },
    );

    expect(result.current.composerFocusRequestId).toBe(0);

    await act(async () => {
      result.current.handleNewThread();
      await Promise.resolve();
    });
    expect(result.current.composerFocusRequestId).toBe(1);

    await act(async () => {
      await result.current.handleNewThreadInWorkspace("/other-workspace");
    });
    expect(result.current.composerFocusRequestId).toBe(2);

    act(() => {
      result.current.beginSessionNavigation("session-a");
    });
    snapshot = makeSnapshot("session-a");
    await act(async () => {
      await Promise.resolve();
    });
    rerender({ snap: snapshot });
    expect(result.current.composerFocusRequestId).toBe(2);

    await act(async () => {
      expect(result.current.goBack()).toBe(true);
      await Promise.resolve();
    });
    expect(result.current.composerFocusRequestId).toBe(3);

    act(() => result.current.handleOpenExtensionPage(page));
    await act(async () => result.current.handleNewThreadWithDraft("Summarize these notes"));
    expect(resetSession).toHaveBeenLastCalledWith({ composerSeed: "Summarize these notes" });
    expect(result.current.activeSurface).toBe("conversation");
    expect(result.current.composerFocusRequestId).toBe(4);
  });

  test("prunes deleted sessions and uninstalled pages synchronously without a stale intermediate commit", async () => {
    const openSession = vi.fn(async () => true);
    let snapshot = makeSnapshot("session-a");
    let runtime = makeRuntime({
      openSession,
      sessions: [
        { sessionId: "session-a" } as SessionListItem,
        { sessionId: "session-b" } as SessionListItem,
      ],
    });
    const observedCanGoBackAfterSessionDelete: boolean[] = [];
    const observedCanGoForwardAfterPageRemoval: boolean[] = [];
    let recordingSessionDelete = false;
    let recordingPageRemoval = false;

    const { result, rerender } = renderHook(
      ({ snap, rt }: { snap: DesktopSnapshot; rt: DesktopRuntime }) => {
        const nav = useAppSurfaceNavigation({
          runtime: rt,
          snapshot: snap,
          activeSessionId: snap.activeSession?.sessionId ?? null,
          sessionMessages: snap.conversation.messages,
          subagentViewActive: false,
          compactionDemoActive: false,
          longConversationListDemoActive: false,
          approvalPreviewDemoActive: false,
          toolCardPreviewDemoActive: false,
        });
        if (recordingSessionDelete) {
          observedCanGoBackAfterSessionDelete.push(nav.canGoBack);
        }
        if (recordingPageRemoval) {
          observedCanGoForwardAfterPageRemoval.push(nav.canGoForward);
        }
        return nav;
      },
      { initialProps: { snap: snapshot, rt: runtime } },
    );

    act(() => {
      result.current.beginSessionNavigation("session-b");
    });
    snapshot = makeSnapshot("session-b");
    await act(async () => {
      await Promise.resolve();
    });
    rerender({ snap: snapshot, rt: runtime });
    expect(result.current.canGoBack).toBe(true);

    // Delete session-a: render-phase reconciliation updates history before commit,
    // so the final committed render never leaves a stale canGoBack: true pass.
    recordingSessionDelete = true;
    runtime = makeRuntime({
      openSession,
      sessions: [{ sessionId: "session-b" } as SessionListItem],
    });
    rerender({ snap: snapshot, rt: runtime });
    recordingSessionDelete = false;
    expect(result.current.canGoBack).toBe(false);
    expect(observedCanGoBackAfterSessionDelete.at(-1)).toBe(false);

    act(() => result.current.handleOpenExtensionPage(page));
    act(() => result.current.handleNavigateExtensionPage("note-1"));
    act(() => {
      result.current.goBack();
    });
    expect(result.current.activeSurface).toBe("extension-page");
    expect(result.current.canGoForward).toBe(true);

    snapshot = makeSnapshot("session-b");
    rerender({ snap: snapshot, rt: runtime });
    expect(result.current.canGoForward).toBe(true);

    recordingPageRemoval = true;
    snapshot = { ...makeSnapshot("session-b", { extensionsList: [] }), extensionsLoading: true };
    rerender({ snap: snapshot, rt: runtime });
    recordingPageRemoval = false;
    expect(result.current.canGoForward).toBe(false);
    expect(observedCanGoForwardAfterPageRemoval.at(-1)).toBe(false);
    expect(result.current.activeSurface).toBe("conversation");
    expect(result.current.extensionPages).toHaveLength(0);
    expect(result.current.canGoBack).toBe(false);

    rerender({ snap: makeSnapshot("session-b"), rt: runtime });
    expect(result.current.extensionPages).toHaveLength(1);
    expect(result.current.activeSurface).toBe("conversation");
  });

  test("keeps deleted routes and disabled pages out of history across owners and cold starts", () => {
    const runtime = makeRuntime();
    const other = { ...noteExtension, id: "demo/other" };
    const loaded = makeSnapshot("session-a", { extensionsList: [noteExtension, other] });
    const loading: DesktopSnapshot = { ...loaded, extensionsList: [], extensionsLoading: true };
    const { result, rerender } = renderHook(
      (snapshot: DesktopSnapshot) =>
        useAppSurfaceNavigation({
          runtime,
          // Streaming snapshots can carry fresh arrays with the same enabled pages.
          snapshot: { ...snapshot, extensionsList: [...snapshot.extensionsList] },
          sessionMessages: snapshot.conversation.messages,
          subagentViewActive: false,
          compactionDemoActive: false,
          longConversationListDemoActive: false,
          approvalPreviewDemoActive: false,
          toolCardPreviewDemoActive: false,
        }),
      { initialProps: loading },
    );
    act(() => result.current.handleOpenExtensionPage({ ...page, route: "note-1" }));
    rerender({ ...loaded, extensionsLoading: true });
    expect(result.current.activePage?.extensionId).toBe(page.extensionId);
    expect(result.current.pageRoute).toBe("note-1");
    act(() =>
      result.current.handleOpenExtensionPage({ ...page, extensionId: other.id, route: "note-1" }),
    );
    act(() => result.current.handleNavigateExtensionPage("note-2", true));
    act(() => result.current.handleForgetExtensionPageRoute("note-2"));
    expect(result.current.pageRoute).toBe("");
    act(() => {
      result.current.goBack();
    });
    expect(result.current.activePage?.extensionId).toBe(page.extensionId);
    expect(result.current.pageRoute).toBe("note-1");
    act(() => result.current.handleOpenSettings());
    rerender({
      ...makeSnapshot("session-a", {
        extensionsList: [{ ...noteExtension, enabled: false }, other],
      }),
      extensionsLoading: true,
    });
    expect(result.current.extensionPages.map((item) => item.extensionId)).toEqual([other.id]);
    act(() => result.current.handleCloseSettings());
    act(() => result.current.handleOpenExtensionPage(page));
    expect(result.current.activeSurface).toBe("conversation");
    rerender(loaded);
    expect(result.current.activeSurface).toBe("conversation");
    act(() => {
      result.current.goBack();
    });
    expect(result.current.activeSurface).toBe("settings");
    act(() => {
      result.current.goBack();
    });
    expect(result.current.activeSurface).toBe("conversation");
  });

  test("promotes draft session in place and pushes external switches cleanly under StrictMode", () => {
    const strictWrapper = ({ children }: { children: ReactNode }) => (
      <StrictMode>{children}</StrictMode>
    );
    const resetSession = vi.fn(async () => true);
    const runtime = makeRuntime({
      resetSession,
      sessions: [{ sessionId: "session-existing" } as SessionListItem],
    });

    const { result, rerender } = renderHook(
      ({ snap }: { snap: DesktopSnapshot }) =>
        useAppSurfaceNavigation({
          runtime,
          snapshot: snap,
          activeSessionId: snap.activeSession?.sessionId ?? null,
          sessionMessages: snap.conversation.messages,
          subagentViewActive: false,
          compactionDemoActive: false,
          longConversationListDemoActive: false,
          approvalPreviewDemoActive: false,
          toolCardPreviewDemoActive: false,
        }),
      {
        initialProps: { snap: makeSnapshot("draft-1", { hasMessages: false }) },
        wrapper: strictWrapper,
      },
    );

    expect(result.current.canGoBack).toBe(false);

    // Same draft materializing replaces the null entry in place (no phantom back entry).
    rerender({ snap: makeSnapshot("draft-1", { hasMessages: true }) });
    expect(result.current.canGoBack).toBe(false);
    expect(result.current.canGoForward).toBe(false);

    // Switching to a fresh empty draft pushes conv(null), and switching away to a different session pushes again.
    rerender({ snap: makeSnapshot("draft-2", { hasMessages: false }) });
    expect(result.current.canGoBack).toBe(true);
    rerender({ snap: makeSnapshot("session-existing", { hasMessages: true }) });
    expect(result.current.canGoBack).toBe(true);

    act(() => {
      expect(result.current.goBack()).toBe(true);
    });
    expect(resetSession).toHaveBeenCalledTimes(1);
    expect(result.current.canGoBack).toBe(true);
    expect(result.current.canGoForward).toBe(true);
  });

  test("opens a setting from another surface in one history step and forgets it on leaving", () => {
    const { result } = renderPageNavigation(makeRuntime(), makeSnapshot("session-a"));
    act(() =>
      result.current.handleOpenSettingsTarget({
        page: { kind: "tab", id: "appearance" },
        anchor: "font",
      }),
    );
    expect(result.current.activeSurface).toBe("settings");
    expect(result.current.settingsTab).toBe("appearance");
    expect(result.current.settingsRevealRequest).toEqual({ anchor: "font" });
    act(() => void result.current.goBack());
    expect(result.current.activeSurface).toBe("conversation");
    expect(result.current.canGoBack).toBe(false);
    act(() => result.current.handleOpenSettings());
    expect(result.current.settingsRevealRequest).toBeNull();
  });

  test("normalizes developer settingsTab to models when import.meta.env.DEV is false", () => {
    const originalDev = import.meta.env.DEV;
    import.meta.env.DEV = false;
    try {
      const runtime = makeRuntime({ sessions: [{ sessionId: "session-a" } as SessionListItem] });
      const snapshot = makeSnapshot("session-a");

      const { result } = renderHook(() =>
        useAppSurfaceNavigation({
          runtime,
          snapshot,
          activeSessionId: snapshot.activeSession?.sessionId ?? null,
          sessionMessages: snapshot.conversation.messages,
          subagentViewActive: false,
          compactionDemoActive: false,
          longConversationListDemoActive: false,
          approvalPreviewDemoActive: false,
          toolCardPreviewDemoActive: false,
        }),
      );

      act(() => {
        result.current.handleOpenSettings();
        result.current.handleSettingsTabChange("developer");
      });

      expect(result.current.settingsTab).toBe("models");
    } finally {
      import.meta.env.DEV = originalDev;
    }
  });
});
