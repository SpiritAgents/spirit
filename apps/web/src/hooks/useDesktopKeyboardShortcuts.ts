import { useEffect, useLayoutEffect, useRef, type MutableRefObject } from "react";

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
  const workspaceToolsOpenRef = useRef(workspaceToolsOpen);
  const workspaceToolTabsRef = useRef(workspaceToolTabs);
  useLayoutEffect(() => {
    workspaceToolsOpenRef.current = workspaceToolsOpen;
    workspaceToolTabsRef.current = workspaceToolTabs;
  }, [workspaceToolTabs, workspaceToolsOpen]);
  useEffect(() => {
    if (disabled) {
      return;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) {
        return;
      }
      if (!isModShortcutPressed(event) || event.key !== "/") {
        return;
      }
      const picker = resolveModelPickerToOpen();
      if (!picker) {
        return;
      }
      event.preventDefault();
      picker.open();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [disabled]);

  // Cmd+B must run in capture: Lexical's $handleKeyDown preventDefaults exact
  // Mod+B (bold) on the editor root before any window bubble listener can toggle.
  // Other host shortcuts stay on bubble so inner surfaces can veto via preventDefault.
  useEffect(() => {
    if (disabled) {
      return;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) {
        return;
      }
      if (event.altKey) {
        return;
      }
      if (!isModShortcutPressed(event) || event.key.toLowerCase() !== "b") {
        return;
      }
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
    };
    window.addEventListener("keydown", onKeyDown, { capture: true });
    return () => window.removeEventListener("keydown", onKeyDown, { capture: true });
  }, [disabled, moveBackgroundShortcutTargetRef, runtime, threadSidebarChromeApiRef]);

  // Cmd+Opt+B is not stolen by Lexical (isBold requires an exact modifier match).
  // Capture here is pairing with Cmd+B, not a necessity for the same bug.
  useEffect(() => {
    if (disabled) {
      return;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) {
        return;
      }
      if (!isModAltShortcutPressed(event)) {
        return;
      }
      if (event.code !== "KeyB") {
        return;
      }
      if (activeSurfaceRef.current !== "conversation") {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      toggleWorkspaceTools();
    };
    window.addEventListener("keydown", onKeyDown, { capture: true });
    return () => window.removeEventListener("keydown", onKeyDown, { capture: true });
  }, [activeSurfaceRef, disabled, toggleWorkspaceTools]);

  // Cmd/Ctrl+Shift+M — enter/exit workspace tools full screen. Registered in the renderer
  // (not the Electron View menu) and limited to the conversation surface; Esc never exits.
  // Capture phase pairs with the Cmd+Opt+B handler above.
  useEffect(() => {
    if (disabled) {
      return;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) {
        return;
      }
      if (!isModShortcutPressed(event) || !event.shiftKey || event.altKey) {
        return;
      }
      if (event.code !== "KeyM") {
        return;
      }
      if (activeSurfaceRef.current !== "conversation") {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      toggleWorkspaceToolsFullScreen();
    };
    window.addEventListener("keydown", onKeyDown, { capture: true });
    return () => window.removeEventListener("keydown", onKeyDown, { capture: true });
  }, [activeSurfaceRef, disabled, toggleWorkspaceToolsFullScreen]);

  useEffect(() => {
    if (disabled) {
      return;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      const action = resolveModTNewToolTabShortcutAction(
        {
          defaultPrevented: event.defaultPrevented,
          key: event.key,
          shiftKey: event.shiftKey,
          altKey: event.altKey,
          modPressed: isModShortcutPressed(event),
        },
        { activeSurface: activeSurfaceRef.current },
      );
      if (!action) {
        return;
      }
      if (!triggerWorkspaceNewToolTabShortcut()) {
        return;
      }
      event.preventDefault();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [activeSurfaceRef, disabled]);

  useEffect(() => {
    if (disabled) {
      return;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      const action = resolveModBackslashSplitShortcutAction(
        {
          defaultPrevented: event.defaultPrevented,
          shiftKey: event.shiftKey,
          altKey: event.altKey,
          code: event.code,
          target: event.target,
          modPressed: isModShortcutPressed(event),
        },
        { activeSurface: activeSurfaceRef.current },
      );
      if (!action) {
        return;
      }
      const direction = action === "split-down" ? "vertical" : "horizontal";
      if (!triggerSplitPaneShortcut(direction)) {
        return;
      }
      event.preventDefault();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [activeSurfaceRef, disabled]);

  // Physical Ctrl+C — abort the in-flight turn; composer may still have draft text.
  useEffect(() => {
    if (disabled) {
      return;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        !shouldTriggerConversationAbortShortcut(event, {
          activeSurface: activeSurfaceRef.current,
          conversationAbortShortcutEligible:
            conversationAbortShortcutTargetRef?.current.eligible ??
            conversationAbortShortcutEligibleRef.current,
        })
      ) {
        return;
      }
      event.preventDefault();
      const sessionId = conversationAbortShortcutTargetRef?.current.sessionId?.trim();
      void runtime.abortConversation(sessionId ? { sessionId } : undefined);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    activeSurfaceRef,
    conversationAbortShortcutEligibleRef,
    conversationAbortShortcutTargetRef,
    disabled,
    runtime,
  ]);

  // Cmd/Ctrl+N — global new session (macOS menu owns the accelerator; Linux menu uses registerAccelerator: false so renderer guards apply).
  useEffect(() => {
    if (disabled || isNativeMenuShortcutOwnerPlatform(desktopShellPlatform())) {
      return;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      const action = resolveModNNewSessionShortcutAction({
        defaultPrevented: event.defaultPrevented,
        key: event.key,
        shiftKey: event.shiftKey,
        altKey: event.altKey,
        modPressed: isModShortcutPressed(event),
        target: event.target,
      });
      if (!action) {
        return;
      }
      event.preventDefault();
      handleNewThread();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [disabled, handleNewThread]);

  useEffect(() => {
    if (disabled) {
      return;
    }
    const shell = getElectronShellBridge();
    if (!shell) {
      return;
    }
    return shell.subscribeNewSession(handleNewThread);
  }, [disabled, handleNewThread]);

  // Cmd/Ctrl+, — open settings (macOS menu owns the accelerator; Linux menu uses registerAccelerator: false so renderer guards apply).
  useEffect(() => {
    if (disabled || isNativeMenuShortcutOwnerPlatform(desktopShellPlatform())) {
      return;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      const action = resolveModCommaSettingsShortcutAction(
        {
          defaultPrevented: event.defaultPrevented,
          key: event.key,
          shiftKey: event.shiftKey,
          altKey: event.altKey,
          modPressed: isModShortcutPressed(event),
          target: event.target,
        },
        { activeSurface: activeSurfaceRef.current },
      );
      if (!action) {
        return;
      }
      event.preventDefault();
      handleOpenSettings();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [activeSurfaceRef, disabled, handleOpenSettings]);

  useEffect(() => {
    if (disabled) {
      return;
    }
    const shell = getElectronShellBridge();
    if (!shell) {
      return;
    }
    return shell.subscribeOpenSettings(handleOpenSettings);
  }, [disabled, handleOpenSettings]);

  useEffect(() => {
    if (disabled) {
      return;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      const action = resolveModBracketHistoryShortcutAction({
        defaultPrevented: event.defaultPrevented,
        isComposing: event.isComposing || event.keyCode === 229,
        shiftKey: event.shiftKey,
        altKey: event.altKey,
        code: event.code,
        target: event.target,
        modPressed: isModShortcutPressed(event),
      });
      if (!action) {
        return;
      }
      event.preventDefault();
      if (action === "back") {
        handleGoBack();
        return;
      }
      handleGoForward();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [disabled, handleGoBack, handleGoForward]);

  useEffect(() => {
    if (disabled) {
      return;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        !shouldTriggerSettingsEscapeShortcut(event, {
          activeSurface: activeSurfaceRef.current,
        })
      ) {
        return;
      }
      event.preventDefault();
      handleCloseSettings();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [activeSurfaceRef, disabled, handleCloseSettings]);

  useEffect(() => {
    if (disabled) {
      return;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      const action = resolveModPShortcutAction({
        defaultPrevented: event.defaultPrevented,
        key: event.key,
        shiftKey: event.shiftKey,
        modPressed: isModShortcutPressed(event),
      });
      if (!action) {
        return;
      }
      event.preventDefault();
      if (action === "action-picker") {
        setActionPickerOpen(true);
        return;
      }
      setFilePickerOpen(true);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [disabled, setActionPickerOpen, setFilePickerOpen]);

  // Cmd/Ctrl+1..9 — sessions by sidebar visual order, or workspace tabs when
  // the last pointer/focus is inside the open right panel. Fires even in
  // editable targets. Embedded Browser webview keys stay in the guest.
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
    const onKeyDown = (event: KeyboardEvent) => {
      const eventLike = {
        defaultPrevented: event.defaultPrevented,
        shiftKey: event.shiftKey,
        altKey: event.altKey,
        code: event.code,
        modPressed: isModShortcutPressed(event),
        target: event.target,
      };
      const action = resolveModDigitShortcutAction(eventLike, {
        workspaceToolsOpen: workspaceToolsOpenRef.current,
      });
      if (!action) {
        return;
      }
      const index = parseModDigitIndex(eventLike);
      if (index == null) {
        return;
      }
      if (action === "tab") {
        const tab = workspaceToolTabsRef.current[index - 1];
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
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [disabled, focusWorkspaceToolTab, handleSelectSession]);

  // Cmd/Ctrl+= / - / 0 — UI layout zoom (macOS menu owns the accelerators; Linux menu uses registerAccelerator: false so renderer guards apply).
  useEffect(() => {
    if (disabled || isNativeMenuShortcutOwnerPlatform(desktopShellPlatform())) {
      return;
    }
    const onKeyDown = (event: KeyboardEvent) => {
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
      if (!action) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      applyUiLayoutZoomAction(action, uiLayoutScaleApi);
    };
    window.addEventListener("keydown", onKeyDown, { capture: true });
    return () => window.removeEventListener("keydown", onKeyDown, { capture: true });
  }, [disabled, uiLayoutScaleApi]);

  useEffect(() => {
    if (disabled) {
      return;
    }
    const shell = getElectronShellBridge();
    if (!shell) {
      return;
    }
    return shell.subscribeUiLayoutZoom((action) => {
      applyUiLayoutZoomAction(action, uiLayoutScaleApi);
    });
  }, [disabled, uiLayoutScaleApi]);
}
