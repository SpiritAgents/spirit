/**
 * @vitest-environment jsdom
 */
import "../components/setup";

import { act, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { extractWebHostPairingToken } from "@/adapters/web";
import { useShellOverlayState } from "@/components/app-shell/use-shell-overlay-state";
import { WorkspaceToolsChromeProvider } from "@/contexts/workspace-tools-chrome-context";
import type { DesktopRuntime } from "@/hooks/useDesktopRuntime";
import { useWorkspaceToolsController } from "@/hooks/useWorkspaceToolsController";
import type { DesktopSnapshot } from "@spiritagent/api/types";

const LAUNCH_SPLASH_ACTIVE_CLASS = "spirit-launch-splash-active";

function OverlayProbe({
  snapshot,
  authGateBlocksLaunchSplash,
  onCapture,
}: {
  snapshot: DesktopSnapshot | null;
  authGateBlocksLaunchSplash: boolean;
  onCapture: (state: ReturnType<typeof useShellOverlayState>) => void;
}) {
  const state = useShellOverlayState({
    snapshot,
    onboardingCompleted: true,
    hostConnectionError: "",
    runtimeError: "",
    authGateBlocksLaunchSplash,
    saveSettingsPatch: vi.fn(async () => true),
  });
  onCapture(state);
  return null;
}

function WorkspaceTabsProbe({
  runtime,
  snapshot,
}: {
  runtime: DesktopRuntime;
  snapshot: DesktopSnapshot | null;
}) {
  useWorkspaceToolsController({
    runtime,
    snapshot,
    activeSessionId: snapshot?.activeSession?.sessionId ?? null,
  });
  return null;
}

describe("Web Host auth gate lifecycle", () => {
  beforeEach(() => {
    document.documentElement.classList.remove(LAUNCH_SPLASH_ACTIVE_CLASS);
  });

  afterEach(() => {
    document.documentElement.classList.remove(LAUNCH_SPLASH_ACTIVE_CLASS);
  });

  it("extracts pairing tokens from URLs, query strings, and raw values while rejecting URLs without token", () => {
    expect(extractWebHostPairingToken("http://127.0.0.1:4121/?token=abc-123")).toBe("abc-123");
    expect(extractWebHostPairingToken("https://host.example/app?foo=1&token=xyz_9#top")).toBe(
      "xyz_9",
    );
    expect(extractWebHostPairingToken("?token=query-only")).toBe("query-only");
    expect(extractWebHostPairingToken("token=bare-param")).toBe("bare-param");
    expect(extractWebHostPairingToken("raw-device-token")).toBe("raw-device-token");
    expect(extractWebHostPairingToken("http://127.0.0.1:4121/")).toBeNull();
    expect(extractWebHostPairingToken("has spaces in value")).toBeNull();
    expect(extractWebHostPairingToken("   ")).toBeNull();
  });

  it("clears spirit-launch-splash-active from html when authGateBlocksLaunchSplash becomes true even after splash started", () => {
    let latest: ReturnType<typeof useShellOverlayState> | null = null;
    const { rerender } = render(
      <OverlayProbe
        snapshot={null}
        authGateBlocksLaunchSplash={false}
        onCapture={(state) => {
          latest = state;
        }}
      />,
    );

    expect(document.documentElement.classList.contains(LAUNCH_SPLASH_ACTIVE_CLASS)).toBe(true);

    act(() => {
      latest?.setLaunchSplashPhase("running");
    });
    expect(document.documentElement.classList.contains(LAUNCH_SPLASH_ACTIVE_CLASS)).toBe(true);

    rerender(
      <OverlayProbe
        snapshot={null}
        authGateBlocksLaunchSplash={true}
        onCapture={(state) => {
          latest = state;
        }}
      />,
    );

    expect(latest!.launchSplashActive).toBe(false);
    expect(latest!.shellUnderlayHidden).toBe(false);
    expect(document.documentElement.classList.contains(LAUNCH_SPLASH_ACTIVE_CLASS)).toBe(false);
  });

  it("gates workspace tool-tabs fetch and SSE subscription until snapshot is loaded and auth is satisfied", () => {
    const getWorkspaceToolTabs = vi.fn(async () => ({
      revision: 1,
      tabs: [],
      activeTabId: "",
      reveal: false,
    }));
    const unsubscribe = vi.fn();
    const subscribeWorkspaceToolTabsUpdates = vi.fn(() => unsubscribe);

    const makeRuntime = (webHostAuthRequired: boolean) =>
      ({
        apiReady: true,
        hostKind: "web",
        webHostAuthRequired,
        getWorkspaceToolTabs,
        subscribeWorkspaceToolTabsUpdates,
        syncWorkspaceToolTabs: vi.fn(async () => {}),
        openExternalUrl: vi.fn(async () => {}),
        statHostTextFile: vi.fn(async () => ({ exists: false, isDirectory: false })),
      }) as unknown as DesktopRuntime;

    const { rerender } = render(
      <WorkspaceToolsChromeProvider>
        <WorkspaceTabsProbe runtime={makeRuntime(false)} snapshot={null} />
      </WorkspaceToolsChromeProvider>,
    );

    // Initial mount before bootstrap snapshot arrives must not fetch or subscribe.
    expect(getWorkspaceToolTabs).not.toHaveBeenCalled();
    expect(subscribeWorkspaceToolTabsUpdates).not.toHaveBeenCalled();

    // Unauthenticated state (401 -> auth gate) must still not fetch or subscribe.
    rerender(
      <WorkspaceToolsChromeProvider>
        <WorkspaceTabsProbe runtime={makeRuntime(true)} snapshot={null} />
      </WorkspaceToolsChromeProvider>,
    );
    expect(getWorkspaceToolTabs).not.toHaveBeenCalled();
    expect(subscribeWorkspaceToolTabsUpdates).not.toHaveBeenCalled();

    // Authenticated bootstrap snapshot ready -> fetches and subscribes once.
    const readySnapshot = {
      workspaceRoot: "/workspace",
      activeSession: { sessionId: "session-1" },
    } as unknown as DesktopSnapshot;

    rerender(
      <WorkspaceToolsChromeProvider>
        <WorkspaceTabsProbe runtime={makeRuntime(false)} snapshot={readySnapshot} />
      </WorkspaceToolsChromeProvider>,
    );
    expect(getWorkspaceToolTabs).toHaveBeenCalledTimes(1);
    expect(subscribeWorkspaceToolTabsUpdates).toHaveBeenCalledTimes(1);

    // Subsequent 401 tears down the subscription.
    rerender(
      <WorkspaceToolsChromeProvider>
        <WorkspaceTabsProbe runtime={makeRuntime(true)} snapshot={readySnapshot} />
      </WorkspaceToolsChromeProvider>,
    );
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });
});
