import { Ellipsis } from "@spiritagent/icons/ellipsis";
import { X } from "@spiritagent/icons/x";
import { Pencil } from "@spiritagent/icons/pencil";
import { Pin } from "@spiritagent/icons/pin";
import { PinSlash } from "@spiritagent/icons/pin-slash";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { MessageCircle, SquareSplitHorizontal, SquareSplitVertical, Trash2 } from "lucide-react";
import { AlertDialog } from "@spiritagent/ui/alert-dialog";
import { Button } from "@spiritagent/ui/button";
import { DesktopLayoutChromeBar as SharedDesktopLayoutChromeBar } from "@spiritagent/ui/chrome/desktop-layout-chrome-bar";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from "@spiritagent/ui/dropdown-menu";
import { runAfterRadixOverlayClose } from "@spiritagent/ui/overlay-motion";

import { AppHistoryNavigationButtons } from "@/components/layout/app-history-navigation-buttons";
import {
  NewThreadShortcutKbd,
  WorkspaceToolsShortcutKbd,
} from "@/components/layout/desktop-shortcut-kbds";
import { ThreadSidebarToggleButton } from "@/components/layout/thread-sidebar-toggle-button";
import { SessionChromeBreadcrumb } from "@/components/session-chrome-breadcrumb";
import type { SessionGitTooltipItem } from "@/components/session-list-git-tooltip";
import { useThreadSidebarChrome } from "@/contexts/thread-sidebar-chrome-context";
import { useWorkspaceToolsChrome } from "@/contexts/workspace-tools-chrome-context";
import {
  DESKTOP_CHROME_TOGGLE_ICON_BTN,
  DESKTOP_OVERLAY_SHORT_LIST_PADDING,
} from "@/lib/desktop-chrome";
import {
  isDarwinElectronShell,
  modBackslashShortcutLabel,
  modShiftBackslashShortcutLabel,
} from "@/lib/desktop-shell";
import { useDarwinWindowFullscreen } from "@/hooks/useDarwinWindowFullscreen";

const splitRightShortcutLabel = modBackslashShortcutLabel();
const splitDownShortcutLabel = modShiftBackslashShortcutLabel();

function isPaneDragBlockedTarget(target: EventTarget | null): boolean {
  return (
    target instanceof Element &&
    Boolean(
      target.closest('button, a, input, textarea, select, [role="menuitem"], [data-no-pane-drag]'),
    )
  );
}

export function DesktopLayoutChromeBar({
  useTranslucency: _useTranslucency,
  showThreadSidebarToggle = true,
  showWorkspaceToggle,
  showSplitMenu = false,
  showSideChat = false,
  showClosePane = false,
  sessionTitle,
  sessionTitleSuffix,
  sessionTooltip,
  subagentPromptText,
  onExitSubagentViewer,
  onNewThread,
  newThreadBusy = false,
  onSplit,
  onSideChat,
  onSplitVertical,
  onClosePane,
  paneId,
  onPaneDragStart,
  onPaneDragEnter: _onPaneDragEnter,
  onPaneDragLeave,
  onPaneDrop,
  showDeleteSession = false,
  deleteSessionDisplayName,
  deleteSessionId,
  deleteSessionBusy = false,
  conversationBusy = false,
  onDeleteSession,
  onDeleteSessionOverlayClosed,
  showRenameSession = false,
  renameSessionId,
  renameSessionDisplayName,
  renameSessionBusy = false,
  onRenameSession,
  sessionPinned = false,
  onTogglePinSession,
}: {
  useTranslucency: boolean;
  showThreadSidebarToggle?: boolean;
  showWorkspaceToggle: boolean;
  showSplitMenu?: boolean;
  showSideChat?: boolean;
  showClosePane?: boolean;
  sessionTitle?: string | null;
  sessionTitleSuffix?: string | null;
  sessionTooltip?: SessionGitTooltipItem | null;
  subagentPromptText?: string | null;
  onExitSubagentViewer?: () => void;
  onNewThread?: () => void;
  newThreadBusy?: boolean;
  onSplit?: () => void;
  onSideChat?: () => void;
  onSplitVertical?: () => void;
  onClosePane?: () => void;
  paneId?: string;
  onPaneDragStart?: (paneId: string) => void;
  onPaneDragEnter?: (
    paneId: string,
    zone: import("@/lib/conversation-split-layout").PaneRepositionZone,
  ) => void;
  onPaneDragLeave?: () => void;
  onPaneDrop?: (
    paneId: string,
    zone: import("@/lib/conversation-split-layout").PaneRepositionZone,
  ) => void;
  showDeleteSession?: boolean;
  deleteSessionDisplayName?: string | null;
  deleteSessionId?: string | null;
  deleteSessionBusy?: boolean;
  conversationBusy?: boolean;
  onDeleteSession?: (sessionId: string) => void | Promise<void>;
  onDeleteSessionOverlayClosed?: () => void | Promise<void>;
  showRenameSession?: boolean;
  renameSessionId?: string | null;
  renameSessionDisplayName?: string | null;
  renameSessionBusy?: boolean;
  onRenameSession?: (sessionId: string, displayName: string) => void | Promise<void>;
  sessionPinned?: boolean;
  onTogglePinSession?: (sessionId: string, pinned: boolean) => void | Promise<void>;
}) {
  const { t } = useTranslation();
  const { open: threadSidebarOpen } = useThreadSidebarChrome();
  const {
    open: workspaceToolsOpen,
    toggle: onToggleWorkspaceTools,
    fullScreen: workspaceToolsFullScreen,
    chromePinned: workspaceToolsChromePinned,
    registerNewThreadChrome,
  } = useWorkspaceToolsChrome();
  const darwinElectron = isDarwinElectronShell();
  const darwinFullScreen = useDarwinWindowFullscreen(darwinElectron);
  const pinSidebarToggleOnDarwin = darwinElectron && !darwinFullScreen;
  const trimmedSessionTitle = sessionTitle?.trim() ?? "";
  const paneDragEnabled = Boolean(paneId && onPaneDragStart);
  const [deleteSessionDialogOpen, setDeleteSessionDialogOpen] = useState(false);
  const [renamingTitle, setRenamingTitle] = useState(false);
  const [renameValue, setRenameValue] = useState("");
  const renameCommitInFlightRef = useRef(false);
  const pendingRenameFocusRef = useRef(false);
  const trimmedDeleteSessionId = deleteSessionId?.trim() ?? "";
  const trimmedDeleteSessionDisplayName = deleteSessionDisplayName?.trim() ?? "";
  const trimmedRenameSessionId = renameSessionId?.trim() ?? "";
  const trimmedRenameSessionDisplayName = renameSessionDisplayName?.trim() ?? "";
  const trimmedSubagentPromptText = subagentPromptText?.trim() ?? "";
  const canRenameTitle =
    showRenameSession &&
    Boolean(onRenameSession) &&
    Boolean(trimmedRenameSessionId) &&
    !trimmedSubagentPromptText;
  const togglePinLabel = sessionPinned
    ? t("threadSidebar.unpinThread")
    : t("threadSidebar.pinThread");

  const handleRenameCancel = useCallback(() => {
    setRenamingTitle(false);
    setRenameValue("");
  }, []);

  const handleRenameStart = useCallback(() => {
    if (renameSessionBusy || conversationBusy || !canRenameTitle) {
      return;
    }
    setRenamingTitle(true);
    setRenameValue(trimmedSessionTitle || trimmedRenameSessionDisplayName);
  }, [
    canRenameTitle,
    conversationBusy,
    renameSessionBusy,
    trimmedRenameSessionDisplayName,
    trimmedSessionTitle,
  ]);

  const handleRenameCommit = useCallback(async () => {
    if (renameCommitInFlightRef.current) {
      return;
    }
    if (!renamingTitle || !onRenameSession || !trimmedRenameSessionId) {
      handleRenameCancel();
      return;
    }
    const trimmed = renameValue.trim();
    const currentName = trimmedSessionTitle || trimmedRenameSessionDisplayName;
    if (!trimmed || trimmed === currentName) {
      handleRenameCancel();
      return;
    }
    renameCommitInFlightRef.current = true;
    try {
      await onRenameSession(trimmedRenameSessionId, trimmed);
      handleRenameCancel();
    } catch {
      // Runtime error banner handles host failures.
    } finally {
      renameCommitInFlightRef.current = false;
    }
  }, [
    handleRenameCancel,
    onRenameSession,
    renameValue,
    renamingTitle,
    trimmedRenameSessionDisplayName,
    trimmedRenameSessionId,
    trimmedSessionTitle,
  ]);

  const [previousRenameSessionId, setPreviousRenameSessionId] = useState(trimmedRenameSessionId);
  if (previousRenameSessionId !== trimmedRenameSessionId) {
    setPreviousRenameSessionId(trimmedRenameSessionId);
    handleRenameCancel();
  }

  const dismissDeleteSessionDialog = useCallback((afterClose?: () => void) => {
    setDeleteSessionDialogOpen(false);
    runAfterRadixOverlayClose(() => {
      afterClose?.();
    });
  }, []);

  const hasNewThreadChrome = Boolean(onNewThread) && showThreadSidebarToggle;

  useEffect(() => {
    if (!hasNewThreadChrome) {
      return;
    }
    return registerNewThreadChrome();
  }, [hasNewThreadChrome, registerNewThreadChrome]);

  const sidebarToggleSlot = (
    <>
      {!showThreadSidebarToggle && pinSidebarToggleOnDarwin ? (
        <div className="h-7 w-0 shrink-0" aria-hidden />
      ) : null}
      {showThreadSidebarToggle && !pinSidebarToggleOnDarwin ? (
        // Win/Linux/Web (and macOS window fullscreen): while the tools panel is full screen these
        // wrappers fixed-pin the toggle and history nav pair above the panel (see styles.css);
        // in-flow otherwise. On macOS windowed, DarwinPinnedTopChrome owns both controls at
        // AppMainFrame level and layout-chrome clears them via margin-left when collapsed.
        <>
          <div
            data-workspace-tools-pinned-sidebar-toggle={workspaceToolsChromePinned ? "" : undefined}
            className="me-1"
          >
            <ThreadSidebarToggleButton />
          </div>
          {workspaceToolsChromePinned ? (
            <div className="me-1 h-7 w-7 shrink-0" aria-hidden />
          ) : null}
          <div
            data-workspace-tools-pinned-nav-controls={workspaceToolsChromePinned ? "" : undefined}
            className="me-1"
          >
            <AppHistoryNavigationButtons />
          </div>
          {workspaceToolsChromePinned ? (
            <div className="me-1 h-7 w-[3.625rem] shrink-0" aria-hidden />
          ) : null}
        </>
      ) : null}
    </>
  );

  const splitMenuSlot = showSplitMenu ? (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className={DESKTOP_CHROME_TOGGLE_ICON_BTN}
          aria-label={t("app.conversationPaneMenu")}
        >
          <Ellipsis className="size-3.5 text-muted-foreground" aria-hidden strokeWidth={1.75} />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className="min-w-40 p-0"
        onCloseAutoFocus={(event) => {
          if (!pendingRenameFocusRef.current) {
            return;
          }
          event.preventDefault();
          pendingRenameFocusRef.current = false;
        }}
      >
        <div className={DESKTOP_OVERLAY_SHORT_LIST_PADDING}>
          {showSideChat ? (
            <DropdownMenuItem className="gap-2" onSelect={() => onSideChat?.()}>
              <MessageCircle className="size-3.5 shrink-0" aria-hidden strokeWidth={1.75} />
              <span>{t("app.sideChat")}</span>
            </DropdownMenuItem>
          ) : null}
          <DropdownMenuItem className="gap-2" onSelect={() => onSplit?.()}>
            <SquareSplitHorizontal className="size-3.5 shrink-0" aria-hidden strokeWidth={1.75} />
            <span>{t("app.splitRight")}</span>
            <DropdownMenuShortcut>{splitRightShortcutLabel}</DropdownMenuShortcut>
          </DropdownMenuItem>
          <DropdownMenuItem className="gap-2" onSelect={() => onSplitVertical?.()}>
            <SquareSplitVertical className="size-3.5 shrink-0" aria-hidden strokeWidth={1.75} />
            <span>{t("app.splitDown")}</span>
            <DropdownMenuShortcut>{splitDownShortcutLabel}</DropdownMenuShortcut>
          </DropdownMenuItem>
          {showClosePane ? (
            <DropdownMenuItem className="gap-2" onSelect={() => onClosePane?.()}>
              <X className="size-3.5 shrink-0" aria-hidden strokeWidth={1.75} />
              <span>{t("app.closePane")}</span>
            </DropdownMenuItem>
          ) : null}
        </div>
        {canRenameTitle ? (
          <>
            <DropdownMenuSeparator />
            <div className={DESKTOP_OVERLAY_SHORT_LIST_PADDING}>
              {onTogglePinSession ? (
                <DropdownMenuItem
                  className="gap-2"
                  onSelect={() => {
                    void onTogglePinSession(trimmedRenameSessionId, !sessionPinned);
                  }}
                >
                  {sessionPinned ? (
                    <PinSlash className="size-3.5 shrink-0" aria-hidden strokeWidth={1.75} />
                  ) : (
                    <Pin className="size-3.5 shrink-0" aria-hidden strokeWidth={1.75} />
                  )}
                  <span>{togglePinLabel}</span>
                </DropdownMenuItem>
              ) : null}
              <DropdownMenuItem
                className="gap-2"
                disabled={renameSessionBusy || conversationBusy}
                title={conversationBusy ? t("threadSidebar.cannotRenameBusyThread") : undefined}
                onSelect={() => {
                  pendingRenameFocusRef.current = true;
                  handleRenameStart();
                }}
              >
                <Pencil className="size-3.5 shrink-0" aria-hidden strokeWidth={1.75} />
                <span>{t("threadSidebar.renameThread")}</span>
              </DropdownMenuItem>
            </div>
          </>
        ) : null}
        {showDeleteSession && onDeleteSession && trimmedDeleteSessionId ? (
          <>
            <DropdownMenuSeparator />
            <div className={DESKTOP_OVERLAY_SHORT_LIST_PADDING}>
              <DropdownMenuItem
                variant="destructive"
                className="gap-2"
                disabled={deleteSessionBusy || conversationBusy}
                title={conversationBusy ? t("threadSidebar.cannotDeleteBusyThread") : undefined}
                onSelect={() => {
                  setDeleteSessionDialogOpen(true);
                }}
              >
                <Trash2 className="size-3.5 shrink-0" aria-hidden strokeWidth={1.75} />
                <span>{t("common.delete")}</span>
              </DropdownMenuItem>
            </div>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  ) : null;

  const deleteDialog = (
    <AlertDialog
      open={deleteSessionDialogOpen}
      onOpenChange={(open) => {
        if (open) {
          setDeleteSessionDialogOpen(true);
        } else if (!deleteSessionBusy) {
          dismissDeleteSessionDialog();
        }
      }}
      title={t("threadSidebar.deleteThreadConfirmTitle", {
        name: trimmedDeleteSessionDisplayName,
      })}
      description={t("threadSidebar.deleteThreadConfirmDescription")}
      confirmLabel={t("common.delete")}
      cancelLabel={t("common.cancel")}
      busy={deleteSessionBusy}
      onConfirm={async () => {
        if (!onDeleteSession) {
          return;
        }
        try {
          await onDeleteSession(trimmedDeleteSessionId);
          dismissDeleteSessionDialog(() => {
            void onDeleteSessionOverlayClosed?.();
          });
        } catch {
          // Keep dialog open; runtime surfaces the error.
        }
      }}
    />
  );

  return (
    <SharedDesktopLayoutChromeBar
      toolbarAriaLabel={t("app.sidebarAndTools")}
      threadSidebarOpen={threadSidebarOpen}
      sidebarToggleSlot={sidebarToggleSlot}
      showThreadSidebarToggle={showThreadSidebarToggle}
      leadingInset={showThreadSidebarToggle}
      onNewThread={onNewThread}
      newThreadBusy={newThreadBusy}
      newThreadAriaLabel={t("threadSidebar.newThread")}
      newThreadTooltipContent={
        <>
          {t("threadSidebar.newThread")} <NewThreadShortcutKbd />
        </>
      }
      workspaceToolsChromePinned={workspaceToolsChromePinned}
      workspaceToolsFullScreen={workspaceToolsFullScreen}
      breadcrumb={
        trimmedSessionTitle || renamingTitle ? (
          <SessionChromeBreadcrumb
            sessionTitle={trimmedSessionTitle || trimmedRenameSessionDisplayName}
            sessionTitleSuffix={sessionTitleSuffix}
            sessionTooltip={sessionTooltip}
            subagentPromptText={subagentPromptText}
            onExitSubagentViewer={onExitSubagentViewer}
            renaming={renamingTitle}
            renameValue={renameValue}
            onRenameValueChange={setRenameValue}
            onRenameCommit={() => void handleRenameCommit()}
            onRenameCancel={handleRenameCancel}
            onRenameStart={canRenameTitle ? handleRenameStart : undefined}
          />
        ) : null
      }
      trailingLeadingSlot={splitMenuSlot}
      showWorkspaceToggle={showWorkspaceToggle}
      workspaceToolsOpen={workspaceToolsOpen}
      onToggleWorkspaceTools={onToggleWorkspaceTools}
      workspaceToggleAriaLabel={workspaceToolsOpen ? t("app.collapseTools") : t("app.expandTools")}
      workspaceToggleTooltipContent={
        <>
          {workspaceToolsOpen ? t("app.collapseTools") : t("app.expandTools")}{" "}
          <WorkspaceToolsShortcutKbd />
        </>
      }
      afterToolbar={deleteDialog}
      className={paneDragEnabled ? "cursor-grab active:cursor-grabbing" : undefined}
      paneId={paneId}
      draggable={paneDragEnabled}
      onDragStart={(event) => {
        if (!paneDragEnabled || !paneId || !onPaneDragStart) {
          return;
        }
        if (isPaneDragBlockedTarget(event.target)) {
          event.preventDefault();
          return;
        }
        onPaneDragStart(paneId);
      }}
      onDragEnd={() => onPaneDragLeave?.()}
      onDragOver={(event) => {
        if (!paneId || !onPaneDrop) {
          return;
        }
        event.preventDefault();
      }}
    />
  );
}
