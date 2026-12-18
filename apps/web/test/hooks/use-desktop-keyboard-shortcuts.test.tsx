/**
 * @vitest-environment jsdom
 */
import "../components/setup";

import { fireEvent, render, renderHook } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { WorkspaceToolsChromeProvider } from "@/contexts/workspace-tools-chrome-context";
import type { AppSurface } from "@/hooks/useAppSurfaceNavigation";
import type { DesktopRuntime } from "@/hooks/useDesktopRuntime";
import { useDesktopKeyboardShortcuts } from "@/hooks/useDesktopKeyboardShortcuts";
import type { WorkspaceToolTab } from "@/lib/workspace-tool-tabs";

import {
  registerThreadSidebarDigitShortcut,
  unregisterThreadSidebarDigitShortcut,
} from "@/lib/thread-sidebar-digit-shortcut-bridge";

function createHarnessProps(overrides: Partial<Parameters<typeof Harness>[0]> = {}) {
  return {
    disabled: false,
    onToggleSidebar: vi.fn(),
    onNewThread: vi.fn(),
    onSelectSession: vi.fn(),
    onOpenSettings: vi.fn(),
    onCloseSettings: vi.fn(),
    onGoBack: vi.fn(() => true),
    onGoForward: vi.fn(() => true),
    onSetActionPickerOpen: vi.fn(),
    onSetFilePickerOpen: vi.fn(),
    onZoomIn: vi.fn(),
    onZoomOut: vi.fn(),
    onResetScale: vi.fn(),
    onFocusWorkspaceToolTab: vi.fn(() => true),
    workspaceToolTabs: [] as readonly WorkspaceToolTab[],
    ...overrides,
  };
}

function useHarnessShortcuts({
  disabled,
  activeSurface = "conversation",
  onToggleSidebar,
  onNewThread,
  onSelectSession,
  onOpenSettings,
  onCloseSettings,
  onGoBack,
  onGoForward,
  onSetActionPickerOpen,
  onSetFilePickerOpen,
  onZoomIn,
  onZoomOut,
  onResetScale,
  onFocusWorkspaceToolTab,
  workspaceToolTabs,
}: {
  disabled: boolean;
  activeSurface?: AppSurface;
  onToggleSidebar: () => void;
  onNewThread: () => void;
  onSelectSession: (sessionId: string) => void;
  onOpenSettings: () => void;
  onCloseSettings: () => void;
  onGoBack: () => boolean;
  onGoForward: () => boolean;
  onSetActionPickerOpen: (open: boolean) => void;
  onSetFilePickerOpen: (open: boolean) => void;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onResetScale: () => void;
  onFocusWorkspaceToolTab: (tabId: string) => boolean;
  workspaceToolTabs: readonly WorkspaceToolTab[];
}) {
  const activeSurfaceRef = useRef<AppSurface>(activeSurface);
  const abortEligibleRef = useRef(false);
  const sidebarApiRef = useRef({ openSidebar: vi.fn(), toggle: onToggleSidebar });

  return useDesktopKeyboardShortcuts({
    disabled,
    runtime: {
      abortConversation: vi.fn(),
      moveToBackground: vi.fn(),
    } as unknown as DesktopRuntime,
    activeSurfaceRef,
    conversationAbortShortcutEligibleRef: abortEligibleRef,
    threadSidebarChromeApiRef: sidebarApiRef,
    handleNewThread: onNewThread,
    handleSelectSession: onSelectSession,
    handleOpenSettings: onOpenSettings,
    handleCloseSettings: onCloseSettings,
    handleGoBack: onGoBack,
    handleGoForward: onGoForward,
    setActionPickerOpen: onSetActionPickerOpen,
    setFilePickerOpen: onSetFilePickerOpen,
    uiLayoutScaleApi: {
      zoomIn: onZoomIn,
      zoomOut: onZoomOut,
      resetScale: onResetScale,
    },
    workspaceToolTabs,
    focusWorkspaceToolTab: onFocusWorkspaceToolTab,
  });
}

function Harness(props: Parameters<typeof useHarnessShortcuts>[0]) {
  useHarnessShortcuts(props);
  return null;
}

describe("useDesktopKeyboardShortcuts", () => {
  beforeEach(() => {
    registerThreadSidebarDigitShortcut({
      resolveVisibleSessions: () => [{ sessionId: "session-1" }],
    });
  });

  afterEach(() => {
    unregisterThreadSidebarDigitShortcut();
    Object.defineProperty(window, "spiritDesktop", {
      configurable: true,
      writable: true,
      value: undefined,
    });
  });

  it("routes only global sidebar page actions and respects disabled, dialog and native menu guards", () => {
    const props = createHarnessProps({ activeSurface: "extension-page" });
    const { result, rerender } = renderHook(useHarnessShortcuts, {
      initialProps: props,
      wrapper: WorkspaceToolsChromeProvider,
    });
    const forward = result.current;
    forward("toggle-sidebar");
    forward("file-picker");
    forward("action-picker");
    forward("new-session");
    forward("open-settings");
    forward("zoom-in");
    forward("back");
    forward(1);
    expect(props.onToggleSidebar).toHaveBeenCalledOnce();
    expect(props.onSetFilePickerOpen).toHaveBeenCalledExactlyOnceWith(true);
    expect(props.onSetActionPickerOpen).toHaveBeenCalledExactlyOnceWith(true);
    expect(props.onSelectSession).toHaveBeenCalledExactlyOnceWith("session-1");
    expect(props.onGoBack).toHaveBeenCalledOnce();
    forward({ key: "n", ctrlKey: true });
    forward("abort");
    forward("session-1");
    expect(props.onSelectSession).toHaveBeenCalledOnce();
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    dialog.dataset.state = "open";
    document.body.append(dialog);
    forward("new-session");
    dialog.remove();
    Object.defineProperty(window, "spiritDesktop", {
      configurable: true,
      value: { platform: "darwin" },
    });
    forward("new-session");
    forward("open-settings");
    forward("zoom-in");
    expect(props.onNewThread).toHaveBeenCalledOnce();
    expect(props.onOpenSettings).toHaveBeenCalledOnce();
    expect(props.onZoomIn).toHaveBeenCalledOnce();
    rerender({ ...props, disabled: true });
    result.current("toggle-sidebar");
    expect(props.onToggleSidebar).toHaveBeenCalledOnce();
  });

  it("suppresses global keyboard and Electron menu shortcuts while disabled (e.g. OOBE / LaunchSplash)", () => {
    const callbacks: {
      newSession: (() => void) | null;
      openSettings: (() => void) | null;
    } = {
      newSession: null,
      openSettings: null,
    };
    const subscribeNewSession = vi.fn((cb: () => void) => {
      callbacks.newSession = cb;
      return () => {
        callbacks.newSession = null;
      };
    });
    const subscribeOpenSettings = vi.fn((cb: () => void) => {
      callbacks.openSettings = cb;
      return () => {
        callbacks.openSettings = null;
      };
    });
    const subscribeUiLayoutZoom = vi.fn(() => () => {});
    Object.defineProperty(window, "spiritDesktop", {
      configurable: true,
      writable: true,
      value: {
        platform: "linux",
        subscribeNewSession,
        subscribeOpenSettings,
        subscribeUiLayoutZoom,
      },
    });

    const props = createHarnessProps({ disabled: true });
    const { rerender } = render(
      <WorkspaceToolsChromeProvider>
        <Harness {...props} />
      </WorkspaceToolsChromeProvider>,
    );

    expect(subscribeNewSession).not.toHaveBeenCalled();
    expect(subscribeOpenSettings).not.toHaveBeenCalled();
    expect(subscribeUiLayoutZoom).not.toHaveBeenCalled();

    fireEvent.keyDown(window, { key: "P", ctrlKey: true, shiftKey: true });
    fireEvent.keyDown(window, { key: "p", ctrlKey: true });
    fireEvent.keyDown(window, { key: "b", ctrlKey: true });
    fireEvent.keyDown(window, { key: "n", ctrlKey: true });
    fireEvent.keyDown(window, { key: ",", ctrlKey: true });
    fireEvent.keyDown(window, { key: "1", code: "Digit1", ctrlKey: true });
    fireEvent.keyDown(window, { key: "=", ctrlKey: true });

    expect(props.onSetActionPickerOpen).not.toHaveBeenCalled();
    expect(props.onSetFilePickerOpen).not.toHaveBeenCalled();
    expect(props.onToggleSidebar).not.toHaveBeenCalled();
    expect(props.onNewThread).not.toHaveBeenCalled();
    expect(props.onOpenSettings).not.toHaveBeenCalled();
    expect(props.onSelectSession).not.toHaveBeenCalled();
    expect(props.onZoomIn).not.toHaveBeenCalled();

    rerender(
      <WorkspaceToolsChromeProvider>
        <Harness {...props} disabled={false} />
      </WorkspaceToolsChromeProvider>,
    );

    expect(subscribeNewSession).toHaveBeenCalledTimes(1);
    expect(subscribeOpenSettings).toHaveBeenCalledTimes(1);
    expect(subscribeUiLayoutZoom).toHaveBeenCalledTimes(1);

    fireEvent.keyDown(window, { key: "P", ctrlKey: true, shiftKey: true });
    fireEvent.keyDown(window, { key: "p", ctrlKey: true });
    fireEvent.keyDown(window, { key: "b", ctrlKey: true });
    fireEvent.keyDown(window, { key: "n", ctrlKey: true });
    fireEvent.keyDown(window, { key: ",", ctrlKey: true });
    fireEvent.keyDown(window, { key: "1", code: "Digit1", ctrlKey: true });
    fireEvent.keyDown(window, { key: "=", ctrlKey: true });
    callbacks.newSession?.();
    callbacks.openSettings?.();

    expect(props.onSetActionPickerOpen).toHaveBeenCalledWith(true);
    expect(props.onSetFilePickerOpen).toHaveBeenCalledWith(true);
    expect(props.onToggleSidebar).toHaveBeenCalledTimes(1);
    expect(props.onNewThread).toHaveBeenCalledTimes(2);
    expect(props.onOpenSettings).toHaveBeenCalledTimes(2);
    expect(props.onSelectSession).toHaveBeenCalledWith("session-1");
    expect(props.onZoomIn).toHaveBeenCalledTimes(1);
  });

  it("keeps window listeners and Electron IPC subscriptions stable across re-renders with new callback/object references while calling latest handlers", () => {
    const callbacks: {
      newSession: (() => void) | null;
      openSettings: (() => void) | null;
      zoom: ((action: "in" | "out" | "reset") => void) | null;
    } = {
      newSession: null,
      openSettings: null,
      zoom: null,
    };
    const subscribeNewSession = vi.fn((cb: () => void) => {
      callbacks.newSession = cb;
      return () => {
        callbacks.newSession = null;
      };
    });
    const subscribeOpenSettings = vi.fn((cb: () => void) => {
      callbacks.openSettings = cb;
      return () => {
        callbacks.openSettings = null;
      };
    });
    const subscribeUiLayoutZoom = vi.fn((cb: (action: "in" | "out" | "reset") => void) => {
      callbacks.zoom = cb;
      return () => {
        callbacks.zoom = null;
      };
    });
    Object.defineProperty(window, "spiritDesktop", {
      configurable: true,
      writable: true,
      value: {
        platform: "linux",
        subscribeNewSession,
        subscribeOpenSettings,
        subscribeUiLayoutZoom,
      },
    });

    const addListenerSpy = vi.spyOn(window, "addEventListener");
    const firstProps = createHarnessProps({ disabled: false });
    const { rerender } = render(
      <WorkspaceToolsChromeProvider>
        <Harness {...firstProps} />
      </WorkspaceToolsChromeProvider>,
    );

    const initialAddCount = addListenerSpy.mock.calls.filter(
      ([type]) => type === "keydown" || type === "pointerdown",
    ).length;
    expect(subscribeNewSession).toHaveBeenCalledTimes(1);
    expect(subscribeOpenSettings).toHaveBeenCalledTimes(1);
    expect(subscribeUiLayoutZoom).toHaveBeenCalledTimes(1);

    // Re-render with brand-new callbacks, runtime object, and uiLayoutScaleApi object.
    const nextProps = createHarnessProps({ disabled: false });
    rerender(
      <WorkspaceToolsChromeProvider>
        <Harness {...nextProps} />
      </WorkspaceToolsChromeProvider>,
    );

    const afterRerenderAddCount = addListenerSpy.mock.calls.filter(
      ([type]) => type === "keydown" || type === "pointerdown",
    ).length;
    expect(afterRerenderAddCount).toBe(initialAddCount);
    expect(subscribeNewSession).toHaveBeenCalledTimes(1);
    expect(subscribeOpenSettings).toHaveBeenCalledTimes(1);
    expect(subscribeUiLayoutZoom).toHaveBeenCalledTimes(1);

    fireEvent.keyDown(document.body, { key: "n", ctrlKey: true });
    fireEvent.keyDown(document.body, { key: "[", code: "BracketLeft", ctrlKey: true });
    fireEvent.keyDown(document.body, { key: "=", ctrlKey: true });
    callbacks.newSession?.();
    callbacks.openSettings?.();
    callbacks.zoom?.("out");

    expect(firstProps.onNewThread).not.toHaveBeenCalled();
    expect(firstProps.onGoBack).not.toHaveBeenCalled();
    expect(firstProps.onZoomIn).not.toHaveBeenCalled();
    expect(firstProps.onZoomOut).not.toHaveBeenCalled();

    expect(nextProps.onNewThread).toHaveBeenCalledTimes(2);
    expect(nextProps.onOpenSettings).toHaveBeenCalledTimes(1);
    expect(nextProps.onGoBack).toHaveBeenCalledTimes(1);
    expect(nextProps.onZoomIn).toHaveBeenCalledTimes(1);
    expect(nextProps.onZoomOut).toHaveBeenCalledTimes(1);

    addListenerSpy.mockRestore();
  });

  it("resets workspace panel region state on cleanup when disabled toggles", () => {
    const panel = document.createElement("div");
    panel.setAttribute("data-spirit-surface", "workspace-panel");
    document.body.appendChild(panel);

    const onFocusWorkspaceToolTab = vi.fn(() => true);
    const props = createHarnessProps({
      disabled: false,
      onFocusWorkspaceToolTab,
      workspaceToolTabs: [{ id: "tab-1", kind: "built-in", builtInKind: "terminal" }],
    });
    const { rerender, unmount } = render(
      <WorkspaceToolsChromeProvider>
        <Harness {...props} />
      </WorkspaceToolsChromeProvider>,
    );

    fireEvent.keyDown(window, { code: "KeyB", ctrlKey: true, altKey: true });
    fireEvent.pointerDown(panel);
    fireEvent.keyDown(window, { key: "1", code: "Digit1", ctrlKey: true });
    expect(onFocusWorkspaceToolTab).toHaveBeenCalledWith("tab-1");
    onFocusWorkspaceToolTab.mockClear();

    rerender(
      <WorkspaceToolsChromeProvider>
        <Harness {...props} disabled />
      </WorkspaceToolsChromeProvider>,
    );
    rerender(
      <WorkspaceToolsChromeProvider>
        <Harness {...props} disabled={false} />
      </WorkspaceToolsChromeProvider>,
    );

    // Mod+1 should now route to sidebar session, not stale workspace panel tab region.
    fireEvent.keyDown(window, { key: "1", code: "Digit1", ctrlKey: true });
    expect(props.onSelectSession).toHaveBeenCalledWith("session-1");
    expect(onFocusWorkspaceToolTab).not.toHaveBeenCalled();

    unmount();
    panel.remove();
  });
});
