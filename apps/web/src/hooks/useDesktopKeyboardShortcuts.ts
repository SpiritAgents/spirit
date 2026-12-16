import { useEffect, useEffectEvent, type MutableRefObject } from "react";

import type { ThreadSidebarChromeApi } from "@/contexts/thread-sidebar-chrome-context";
import {
  useWorkspaceToolsChromeActions,
  useWorkspaceToolsChromeOpen,
} from "@/contexts/workspace-tools-chrome-context";
import { getElectronShellBridge } from "@/adapters/electron";
import type { DesktopRuntime } from "@/hooks/useDesktopRuntime";
import { resolveModelPickerToOpen } from "@/lib/model-picker-shortcut-bridge";
import {
  desktopShellPlatform,
  isModAltShortcutPressed,
  isModShortcutPressed,
} from "@/lib/desktop-shell";
import {
  isNativeMenuShortcutOwnerPlatform,
  parseModDigitIndex,
  resolveModBackslashSplitShortcutAction,
  resolveModBracketHistoryShortcutAction,
  resolveModCommaSettingsShortcutAction,
  resolveModDigitShortcutAction,
  resolveModNNewSessionShortcutAction,
  resolveModPShortcutAction,
  resolveModTNewToolTabShortcutAction,
  setWorkspacePanelRegionActive,
  shouldTriggerConversationAbortShortcut,
  shouldTriggerSettingsEscapeShortcut,
} from "@/lib/desktop-keyboard-shortcut-eligibility";
import { resolveVisibleSidebarSessionsForDigitShortcut } from "@/lib/thread-sidebar-digit-shortcut-bridge";
import { triggerWorkspaceNewToolTabShortcut } from "@/lib/workspace-new-tool-tab-shortcut-bridge";
import { triggerSplitPaneShortcut } from "@/lib/split-pane-shortcut-bridge";
import { resolveUiLayoutZoomShortcutAction } from "@/lib/ui-layout-scale";
import type { WorkspaceToolTab } from "@/lib/workspace-tool-tabs";
import type { AppSurface } from "@/hooks/useAppSurfaceNavigation";
import type { ConversationAbortShortcutTargetRef } from "@/lib/conversation-abort-shortcut";
import type { MoveBackgroundShortcutTargetRef } from "@/lib/move-background-shortcut";

export type UiLayoutScaleShortcutApi = {
  zoomIn: () => void;
  zoomOut: () => void;
  resetScale: () => void;
};

function applyUiLayoutZoomAction(
  action: "in" | "out" | "reset",
  api: UiLayoutScaleShortcutApi,
): void {
  if (action === "in") {
    api.zoomIn();
    return;
  }
  if (action === "out") {
    api.zoomOut();
    return;
  }
  api.resetScale();
}

export type UseDesktopKeyboardShortcutsOptions = {
  disabled?: boolean;
  runtime: DesktopRuntime;
  activeSurfaceRef: MutableRefObject<AppSurface>;
  conversationAbortShortcutEligibleRef: MutableRefObject<boolean>;
  conversationAbortShortcutTargetRef?: ConversationAbortShortcutTargetRef;
  moveBackgroundShortcutTargetRef?: MoveBackgroundShortcutTargetRef;
  threadSidebarChromeApiRef: MutableRefObject<ThreadSidebarChromeApi | null>;
  handleNewThread: () => void;
  handleSelectSession: (sessionId: string) => void;
  handleOpenSettings: () => void;
  handleCloseSettings: () => void;
  handleGoBack: () => boolean;
  handleGoForward: () => boolean;
  setActionPickerOpen: (open: boolean) => void;
  setFilePickerOpen: (open: boolean) => void;
  uiLayoutScaleApi: UiLayoutScaleShortcutApi;
  workspaceToolTabs: readonly WorkspaceToolTab[];
  focusWorkspaceToolTab: (tabId: string) => boolean;
};

export function useDesktopKeyboardShortcuts({
  disabled = false,
  runtime,
  activeSurfaceRef,
  conversationAbortShortcutEligibleRef,
  conversationAbortShortcutTargetRef,
  moveBackgroundShortcutTargetRef,
  threadSidebarChromeApiRef,
  handleNewThread,
  handleSelectSession,
  handleOpenSettings,
  handleCloseSettings,
  handleGoBack,
  handleGoForward,
  setActionPickerOpen,
  setFilePickerOpen,
  uiLayoutScaleApi,
  workspaceToolTabs,
  focusWorkspaceToolTab,
}: UseDesktopKeyboardShortcutsOptions) {
  const { toggle: toggleWorkspaceTools, toggleFullScreen: toggleWorkspaceToolsFullScreen } =
    useWorkspaceToolsChromeActions();
  const workspaceToolsOpen = useWorkspaceToolsChromeOpen();

  // Capture-phase shortcuts:
  // - Cmd/Ctrl+B must run in capture because Lexical's $handleKeyDown preventDefaults exact
  //   Mod+B (bold) on the editor root before any window bubble listener can toggle.
  // - Cmd/Ctrl+Opt+B and Cmd/Ctrl+Shift+M pair with Cmd/Ctrl+B on capture.
  // - Cmd/Ctrl+= / - / 0 (UI layout zoom) run on capture on non-native-menu platforms.
  const onCaptureKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented) {
      return;
    }

    if (!event.altKey && isModShortcutPressed(event) && event.key.toLowerCase() === "b") {
      const backgroundTarget = moveBackgroundShortcutTargetRef?.current;
      if (backgroundTarget?.eligible && backgroundTarget.toolCallId) {
        event.preventDefault();
        event.stopPropagation();
        void runtime.moveToBackground(backgroundTarget.toolCallId);
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      threadSidebarChromeApiRef.current?.toggle();
      return;
    }

    if (isModAltShortcutPressed(event) && event.code === "KeyB") {
      if (activeSurfaceRef.current !== "conversation") {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      toggleWorkspaceTools();
      return;
    }

    // Cmd/Ctrl+Shift+M — enter/exit workspace tools full screen. Registered in the renderer
    // (not the Electron View menu) and limited to the conversation surface; Esc never exits.
    if (isModShortcutPressed(event) && event.shiftKey && !event.altKey && event.code === "KeyM") {
      if (activeSurfaceRef.current !== "conversation") {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      toggleWorkspaceToolsFullScreen();
      return;
    }

    // Cmd/Ctrl+= / - / 0 — UI layout zoom (macOS menu owns the accelerators; Linux menu uses
    // registerAccelerator: false so renderer guards apply).
    if (!isNativeMenuShortcutOwnerPlatform(desktopShellPlatform())) {
      const target = event.target;
      if (
        target instanceof Node &&
        document.querySelector('[data-spirit-surface="workspace-image-preview"]')?.contains(target)
      ) {
        return;
      }
      const action = resolveUiLayoutZoomShortcutAction({
        defaultPrevented: event.defaultPrevented,
        modPressed: isModShortcutPressed(event),
        altKey: event.altKey,
        key: event.key,
      });
      if (action) {
        event.preventDefault();
        event.stopPropagation();
        applyUiLayoutZoomAction(action, uiLayoutScaleApi);
      }
    }
  });

  // Bubble-phase shortcuts so inner surfaces can veto via preventDefault.
  const onBubbleKeyDown = useEffectEvent((event: KeyboardEvent) => {
    const modPressed = isModShortcutPressed(event);

    // Cmd/Ctrl+/ — open model picker.
    if (!event.defaultPrevented && modPressed && event.key === "/") {
      const picker = resolveModelPickerToOpen();
      if (picker) {
        event.preventDefault();
        picker.open();
        return;
      }
    }

    // Cmd/Ctrl+T — open a new workspace tool tab.
    const newToolTabAction = resolveModTNewToolTabShortcutAction(
      {
        defaultPrevented: event.defaultPrevented,
        key: event.key,
        shiftKey: event.shiftKey,
        altKey: event.altKey,
        modPressed,
      },
      { activeSurface: activeSurfaceRef.current },
    );
    if (newToolTabAction) {
      if (triggerWorkspaceNewToolTabShortcut()) {
        event.preventDefault();
      }
      return;
    }

    // Cmd/Ctrl+\ — split conversation pane.
    const splitAction = resolveModBackslashSplitShortcutAction(
      {
        defaultPrevented: event.defaultPrevented,
        shiftKey: event.shiftKey,
        altKey: event.altKey,
        code: event.code,
        target: event.target,
        modPressed,
      },
      { activeSurface: activeSurfaceRef.current },
    );
    if (splitAction) {
      const direction = splitAction === "split-down" ? "vertical" : "horizontal";
      if (triggerSplitPaneShortcut(direction)) {
        event.preventDefault();
      }
      return;
    }

    // Physical Ctrl+C — abort the in-flight turn; composer may still have draft text.
    if (
      shouldTriggerConversationAbortShortcut(event, {
        activeSurface: activeSurfaceRef.current,
        conversationAbortShortcutEligible:
          conversationAbortShortcutTargetRef?.current.eligible ??
          conversationAbortShortcutEligibleRef.current,
      })
    ) {
      event.preventDefault();
      const sessionId = conversationAbortShortcutTargetRef?.current.sessionId?.trim();
      void runtime.abortConversation(sessionId ? { sessionId } : undefined);
      return;
    }

    const rendererOwnsMenuShortcuts = !isNativeMenuShortcutOwnerPlatform(desktopShellPlatform());

    // Cmd/Ctrl+N — global new session (macOS menu owns the accelerator; Linux menu uses
    // registerAccelerator: false so renderer guards apply).
    if (rendererOwnsMenuShortcuts) {
      const newSessionAction = resolveModNNewSessionShortcutAction({
        defaultPrevented: event.defaultPrevented,
        key: event.key,
        shiftKey: event.shiftKey,
        altKey: event.altKey,
        modPressed,
        target: event.target,
      });
      if (newSessionAction) {
        event.preventDefault();
        handleNewThread();
        return;
      }

      // Cmd/Ctrl+, — open settings.
      const settingsAction = resolveModCommaSettingsShortcutAction(
        {
          defaultPrevented: event.defaultPrevented,
          key: event.key,
          shiftKey: event.shiftKey,
          altKey: event.altKey,
          modPressed,
          target: event.target,
        },
        { activeSurface: activeSurfaceRef.current },
      );
      if (settingsAction) {
        event.preventDefault();
        handleOpenSettings();
        return;
      }
    }

    // Cmd/Ctrl+[ and Cmd/Ctrl+] — navigation history back / forward.
    const historyAction = resolveModBracketHistoryShortcutAction({
      defaultPrevented: event.defaultPrevented,
      isComposing: event.isComposing || event.keyCode === 229,
      shiftKey: event.shiftKey,
      altKey: event.altKey,
      code: event.code,
      target: event.target,
      modPressed,
    });
    if (historyAction) {
      event.preventDefault();
      if (historyAction === "back") {
        handleGoBack();
        return;
      }
      handleGoForward();
      return;
    }

    // Escape — close settings and return to the previous non-settings surface.
    if (
      shouldTriggerSettingsEscapeShortcut(event, {
        activeSurface: activeSurfaceRef.current,
      })
    ) {
      event.preventDefault();
      handleCloseSettings();
      return;
    }

    // Cmd/Ctrl+P and Cmd/Ctrl+Shift+P — file picker / action picker.
    const pickerAction = resolveModPShortcutAction({
      defaultPrevented: event.defaultPrevented,
      key: event.key,
      shiftKey: event.shiftKey,
      modPressed,
    });
    if (pickerAction) {
      event.preventDefault();
      if (pickerAction === "action-picker") {
        setActionPickerOpen(true);
        return;
      }
      setFilePickerOpen(true);
      return;
    }

    // Cmd/Ctrl+1..9 — sessions by sidebar visual order, or workspace tabs when
    // the last pointer/focus is inside the open right panel. Fires even in
    // editable targets. Embedded Browser webview keys stay in the guest.
    const digitEventLike = {
      defaultPrevented: event.defaultPrevented,
      shiftKey: event.shiftKey,
      altKey: event.altKey,
      code: event.code,
      modPressed,
      target: event.target,
    };
    const digitAction = resolveModDigitShortcutAction(digitEventLike, {
      workspaceToolsOpen,
    });
    if (!digitAction) {
      return;
    }
    const index = parseModDigitIndex(digitEventLike);
    if (index == null) {
      return;
    }
    if (digitAction === "tab") {
      const tab = workspaceToolTabs[index - 1];
      if (!tab || !focusWorkspaceToolTab(tab.id)) {
        return;
      }
      event.preventDefault();
      return;
    }
    const session = resolveVisibleSidebarSessionsForDigitShortcut()[index - 1];
    if (!session) {
      return;
    }
    handleSelectSession(session.sessionId);
    event.preventDefault();
  });

  const onElectronNewSession = useEffectEvent(() => {
    handleNewThread();
  });

  const onElectronOpenSettings = useEffectEvent(() => {
    handleOpenSettings();
  });

  const onElectronUiLayoutZoom = useEffectEvent((action: "in" | "out" | "reset") => {
    applyUiLayoutZoomAction(action, uiLayoutScaleApi);
  });

  useEffect(() => {
    if (disabled) {
      return;
    }
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      setWorkspacePanelRegionActive(
        target instanceof Element &&
          Boolean(target.closest('[data-spirit-surface="workspace-panel"]')),
      );
    };
    window.addEventListener("keydown", onCaptureKeyDown, { capture: true });
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onBubbleKeyDown);
    return () => {
      window.removeEventListener("keydown", onCaptureKeyDown, { capture: true });
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onBubbleKeyDown);
      setWorkspacePanelRegionActive(false);
    };
  }, [disabled]);

  useEffect(() => {
    if (disabled) {
      return;
    }
    const shell = getElectronShellBridge();
    if (!shell) {
      return;
    }
    const unsubscribeNewSession = shell.subscribeNewSession(onElectronNewSession);
    const unsubscribeOpenSettings = shell.subscribeOpenSettings(onElectronOpenSettings);
    const unsubscribeUiLayoutZoom = shell.subscribeUiLayoutZoom(onElectronUiLayoutZoom);
    return () => {
      unsubscribeNewSession();
      unsubscribeOpenSettings();
      unsubscribeUiLayoutZoom();
    };
  }, [disabled]);
}
