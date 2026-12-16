/** @vitest-environment jsdom */

import "../components/setup";

import { act, render } from "@testing-library/react";
import { useCallback, useRef, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { DesktopRuntimeCore } from "@/hooks/desktop-runtime/types";
import { useLiveUpdates } from "@/hooks/desktop-runtime/use-live-updates";
import type { HostApi } from "@/host-api";
import { changeLanguage } from "@/lib/i18n";
import type { DesktopLiveUpdate, DesktopSnapshot, SessionListItem } from "@spiritagent/api/types";

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeSnapshot(overrides?: {
  sessionId?: string;
  revision?: number;
  isBusy?: boolean;
}): DesktopSnapshot {
  return {
    runtimeReady: true,
    workspaceRoot: "/workspace",
    workspaceBinding: "project",
    availableWorkspaces: [],
    activeSession: {
      sessionId: overrides?.sessionId ?? "session-1",
      displayName: "Session 1",
      readOnly: false,
    },
    config: {
      activeModel: { providerId: "prov-1", name: "model-a" },
      models: [],
      providers: [],
      agentMode: "agent",
    },
    remoteControl: {
      config: { enabled: false, host: "127.0.0.1", port: 7788 },
    },
    dreams: {
      settings: { enabled: false, debugMode: false },
      collector: { state: "idle", processedCount: 0 },
    },
    lsp: { userEnabled: true },
    codeCompletion: { userEnabled: true },
    attribution: { commitEnabled: true, prEnabled: true },
    webToolExposure: { webFetchEnabled: true },
    git: { isRepository: false },
    conversation: {
      revision: overrides?.revision ?? 1,
      isBusy: overrides?.isBusy ?? false,
      messages: [],
    },
  } as unknown as DesktopSnapshot;
}

describe("useLiveUpdates", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("completes listSessions when fallback poll transitions isBusy to false and cleans up sleep timer", async () => {
    vi.useFakeTimers();

    const busySnap = makeSnapshot({ sessionId: "session-1", revision: 1, isBusy: true });
    const idleSnap = makeSnapshot({ sessionId: "session-1", revision: 2, isBusy: false });
    const listDeferred = createDeferred<SessionListItem[]>();
    const otherBusySessions = [
      { sessionId: "session-1", isBusy: false, isActive: true },
      { sessionId: "session-2", isBusy: true, isActive: false },
    ] as SessionListItem[];
    const allIdleSessions = [
      { sessionId: "session-1", isBusy: false, isActive: true },
      { sessionId: "session-2", isBusy: false, isActive: false },
    ] as SessionListItem[];

    const poll = vi
      .fn<() => Promise<DesktopSnapshot>>()
      .mockResolvedValueOnce(idleSnap)
      .mockResolvedValueOnce(idleSnap);
    const listSessions = vi
      .fn<() => Promise<SessionListItem[]>>()
      .mockReturnValueOnce(listDeferred.promise)
      .mockResolvedValueOnce(allIdleSessions);

    const api = {
      kind: "web",
      poll,
      listSessions,
      subscribeEventStreamHealth: vi.fn((cb: (healthy: boolean) => void) => {
        cb(false);
        return () => {};
      }),
      subscribeDreamUpdates: vi.fn(() => () => {}),
      subscribeAutomationsUpdates: vi.fn(() => () => {}),
      syncLocale: vi.fn(async () => idleSnap),
      providerListCatalog: vi.fn(async () => ({ items: [] })),
      providerListInstances: vi.fn(async () => ({ instances: [] })),
    } as unknown as HostApi;

    const appliedSnapshots: DesktopSnapshot[] = [];
    const appliedSessionLists: SessionListItem[][] = [];

    function Harness() {
      const [snapshot, setSnapshot] = useState<DesktopSnapshot | null>(busySnap);
      const [sessions, setSessions] = useState<SessionListItem[]>([]);
      const snapshotRef = useRef<DesktopSnapshot | null>(busySnap);
      const busyActionRef = useRef<"" | "session">("");
      const webViewingSessionIdRef = useRef("session-1");
      const localeSwitchInFlightRef = useRef(0);
      const pendingUiLocaleRef = useRef<string | null>(null);
      const settingsRef = useRef({} as DesktopRuntimeCore["settingsRef"]["current"]);

      const applySnapshot = useCallback((next: DesktopSnapshot) => {
        snapshotRef.current = next;
        appliedSnapshots.push(next);
        setSnapshot(next);
      }, []);

      const applySessionList = useCallback((list: SessionListItem[]) => {
        appliedSessionLists.push(list);
        setSessions(list);
      }, []);

      const core = {
        api,
        snapshot,
        snapshotRef,
        settingsRef,
        busyActionRef,
        webViewingSessionIdRef,
        localeSwitchInFlightRef,
        pendingUiLocaleRef,
        setRuntimeError: vi.fn(),
        setWebHostAuthRequired: vi.fn(),
        setSettings: vi.fn(),
        applySnapshot,
        applySessionList,
        refreshSessions: vi.fn(async () => {}),
      } as unknown as DesktopRuntimeCore;

      const hasBusySession =
        snapshot?.conversation.isBusy === true || sessions.some((item) => item.isBusy === true);

      useLiveUpdates({
        core,
        hasBusySession,
        commitLocaleProviderState: vi.fn(),
      });
      return null;
    }

    const rendered = render(<Harness />);

    // First poll returns isBusy=false; listSessions() must complete before snapshot flips effect off.
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(poll).toHaveBeenCalledTimes(1);
    expect(listSessions).toHaveBeenCalledTimes(1);
    // Snapshot is committed together with the session list so cleanup does not abort listSessions.
    expect(appliedSnapshots).toHaveLength(0);

    await act(async () => {
      listDeferred.resolve(otherBusySessions);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(appliedSnapshots).toEqual([idleSnap]);
    expect(appliedSessionLists).toEqual([otherBusySessions]);
    // Another session is still busy, so a sleep timer is scheduled for the next poll iteration.
    expect(vi.getTimerCount()).toBe(1);

    // Unmounting while sleeping clears the pending timeout immediately.
    rendered.unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("ignores stale resyncFromFullSnapshot poll responses after unmount or api swap", async () => {
    const baseSnapshot = makeSnapshot({ sessionId: "session-1", revision: 1 });
    const staleFull = makeSnapshot({ sessionId: "session-1", revision: 99 });
    const pollDeferred1 = createDeferred<DesktopSnapshot>();
    const pollDeferred2 = createDeferred<DesktopSnapshot>();

    let dreamListener1: ((update: DesktopLiveUpdate) => void) | undefined;
    let dreamListener2: ((update: DesktopLiveUpdate) => void) | undefined;

    const api1 = {
      kind: "electron",
      poll: vi.fn(() => pollDeferred1.promise),
      subscribeDreamUpdates: vi.fn((cb: (update: DesktopLiveUpdate) => void) => {
        dreamListener1 = cb;
        return () => {
          dreamListener1 = undefined;
        };
      }),
      subscribeAutomationsUpdates: vi.fn(() => () => {}),
    } as unknown as HostApi;

    const api2 = {
      kind: "electron",
      poll: vi.fn(() => pollDeferred2.promise),
      subscribeDreamUpdates: vi.fn((cb: (update: DesktopLiveUpdate) => void) => {
        dreamListener2 = cb;
        return () => {
          dreamListener2 = undefined;
        };
      }),
      subscribeAutomationsUpdates: vi.fn(() => () => {}),
    } as unknown as HostApi;

    const appliedSnapshots: DesktopSnapshot[] = [];

    function Harness({ api }: { api: HostApi }) {
      const snapshotRef = useRef<DesktopSnapshot | null>(baseSnapshot);
      const busyActionRef = useRef<"" | "session">("");
      const webViewingSessionIdRef = useRef("");
      const localeSwitchInFlightRef = useRef(0);
      const pendingUiLocaleRef = useRef<string | null>(null);
      const settingsRef = useRef({} as DesktopRuntimeCore["settingsRef"]["current"]);

      const core = {
        api,
        snapshot: baseSnapshot,
        snapshotRef,
        settingsRef,
        busyActionRef,
        webViewingSessionIdRef,
        localeSwitchInFlightRef,
        pendingUiLocaleRef,
        setRuntimeError: vi.fn(),
        setWebHostAuthRequired: vi.fn(),
        setSettings: vi.fn(),
        applySnapshot: (next: DesktopSnapshot) => {
          appliedSnapshots.push(next);
        },
        applySessionList: vi.fn(),
        refreshSessions: vi.fn(async () => {}),
      } as unknown as DesktopRuntimeCore;

      useLiveUpdates({
        core,
        hasBusySession: false,
        commitLocaleProviderState: vi.fn(),
      });
      return null;
    }

    const { rerender, unmount } = render(<Harness api={api1} />);

    // Emit an out-of-base delta so api1 starts resyncFromFullSnapshot().
    act(() => {
      dreamListener1?.({
        kind: "conversation-delta",
        sessionId: "session-1",
        baseRevision: 5,
        revision: 6,
        fromIndex: 0,
        totalCount: 0,
        tailMessages: [],
        conversationHead: { isBusy: false },
      } as unknown as DesktopLiveUpdate);
    });
    expect(api1.poll).toHaveBeenCalledTimes(1);

    // Swap to api2 while api1's poll is still in flight.
    rerender(<Harness api={api2} />);

    await act(async () => {
      pollDeferred1.resolve(staleFull);
      await Promise.resolve();
    });
    expect(appliedSnapshots).toEqual([]);

    // Trigger resync on api2 and unmount before it settles.
    act(() => {
      dreamListener2?.({
        kind: "conversation-delta",
        sessionId: "session-1",
        baseRevision: 5,
        revision: 6,
        fromIndex: 0,
        totalCount: 0,
        tailMessages: [],
        conversationHead: { isBusy: false },
      } as unknown as DesktopLiveUpdate);
    });
    expect(api2.poll).toHaveBeenCalledTimes(1);

    unmount();
    await act(async () => {
      pollDeferred2.resolve(staleFull);
      await Promise.resolve();
    });
    expect(appliedSnapshots).toEqual([]);
  });

  it("releases localeSwitchInFlightRef and skips stale locale commit after unmount", async () => {
    const syncLocaleDeferred = createDeferred<DesktopSnapshot>();
    const api = {
      kind: "electron",
      poll: vi.fn(async () => makeSnapshot()),
      subscribeDreamUpdates: vi.fn(() => () => {}),
      subscribeAutomationsUpdates: vi.fn(() => () => {}),
      syncLocale: vi.fn(() => syncLocaleDeferred.promise),
      providerListCatalog: vi.fn(async () => ({ items: [] })),
      providerListInstances: vi.fn(async () => ({ instances: [] })),
    } as unknown as HostApi;

    const applySnapshot = vi.fn();
    const commitLocaleProviderState = vi.fn();
    const localeSwitchInFlightRef = { current: 0 };

    function Harness() {
      const snapshotRef = useRef<DesktopSnapshot | null>(makeSnapshot());
      const busyActionRef = useRef<"" | "session">("");
      const webViewingSessionIdRef = useRef("");
      const pendingUiLocaleRef = useRef<string | null>(null);
      const settingsRef = useRef({} as DesktopRuntimeCore["settingsRef"]["current"]);

      const core = {
        api,
        snapshot: snapshotRef.current,
        snapshotRef,
        settingsRef,
        busyActionRef,
        webViewingSessionIdRef,
        localeSwitchInFlightRef,
        pendingUiLocaleRef,
        setRuntimeError: vi.fn(),
        setWebHostAuthRequired: vi.fn(),
        setSettings: vi.fn(),
        applySnapshot,
        applySessionList: vi.fn(),
        refreshSessions: vi.fn(async () => {}),
      } as unknown as DesktopRuntimeCore;

      useLiveUpdates({
        core,
        hasBusySession: false,
        commitLocaleProviderState,
      });
      return null;
    }

    const rendered = render(<Harness />);
    const switchPromise = changeLanguage("ja");
    await vi.waitFor(() => {
      expect(localeSwitchInFlightRef.current).toBe(1);
    });

    rendered.unmount();

    await act(async () => {
      syncLocaleDeferred.resolve(makeSnapshot({ revision: 5 }));
      await switchPromise;
    });

    expect(localeSwitchInFlightRef.current).toBe(0);
    expect(applySnapshot).not.toHaveBeenCalled();
    expect(commitLocaleProviderState).not.toHaveBeenCalled();

    await changeLanguage("en-US");
  });
});
