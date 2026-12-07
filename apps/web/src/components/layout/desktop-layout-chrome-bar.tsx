import { Ellipsis } from "@spiritagent/icons/ellipsis";
import { X } from "@spiritagent/icons/x";
import { Pencil } from "@spiritagent/icons/pencil";
import { Pin } from "@spiritagent/icons/pin";
import { PinSlash } from "@spiritagent/icons/pin-slash";
import { Plus } from "@spiritagent/icons/plus";
import { SidebarRight } from "@spiritagent/icons/sidebar-right";
import { SidebarRightCollapsed } from "@spiritagent/icons/sidebar-right-collapsed";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { MessageCircle, SquareSplitHorizontal, SquareSplitVertical, Trash2 } from "lucide-react";

import {
  NewThreadShortcutKbd,
  WorkspaceToolsShortcutKbd,
} from "@/components/layout/desktop-shortcut-kbds";
import { ThreadSidebarToggleButton } from "@/components/layout/thread-sidebar-toggle-button";
import { SessionChromeBreadcrumb } from "@/components/session-chrome-breadcrumb";
import type { SessionGitTooltipItem } from "@/components/session-list-git-tooltip";
import { Button } from "@/components/ui/button";
import { AlertDialog } from "@/components/ui/alert-dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useThreadSidebarChrome } from "@/contexts/thread-sidebar-chrome-context";
import { useWorkspaceToolsChrome } from "@/contexts/workspace-tools-chrome-context";
import {
  DESKTOP_CHROME_TOGGLE_ICON_BTN,
  DESKTOP_SHELL_LAYOUT_TRANSITION,
} from "@/lib/desktop-chrome";
import {
  isDarwinElectronShell,
  modBackslashShortcutLabel,
  modShiftBackslashShortcutLabel,
} from "@/lib/desktop-shell";
import { runAfterRadixOverlayClose } from "@/lib/overlay-motion";
import { useDarwinWindowFullscreen } from "@/hooks/useDarwinWindowFullscreen";
import { cn } from "@/lib/utils";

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
  const showTrailingActions = showWorkspaceToggle || showSplitMenu;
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

  useEffect(() => {
    if (!onNewThread || !showThreadSidebarToggle) {
      return;
    }
    return registerNewThreadChrome();
  }, [onNewThread, registerNewThreadChrome, showThreadSidebarToggle]);

  return (
    <div
      role="toolbar"
      aria-label={t("app.sidebarAndTools")}
      data-spirit-surface="layout-chrome"
      data-thread-sidebar-open={threadSidebarOpen ? "true" : "false"}
      data-macos-leading-inset={showThreadSidebarToggle ? "true" : "false"}
      data-pane-id={paneId}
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
      className={cn(
        "flex h-8 shrink-0 items-center gap-2 px-2",
        showTrailingActions ? "justify-between" : "justify-start",
        paneDragEnabled && "cursor-grab active:cursor-grabbing",
      )}
      onDragOver={(event) => {
        if (!paneId || !onPaneDrop) {
          return;
        }
        event.preventDefault();
      }}
    >
      <div className="flex min-w-0 flex-1 items-center">
        {!showThreadSidebarToggle && pinSidebarToggleOnDarwin ? (
          <div className="h-7 w-0 shrink-0" aria-hidden />
        ) : null}
        {showThreadSidebarToggle ? (
          pinSidebarToggleOnDarwin ? (
            <div data-darwin-pinned-sidebar-toggle>
              <ThreadSidebarToggleButton />
            </div>
          ) : (
            // Win/Linux (and macOS window fullscreen): while the tools panel is full screen this
            // wrapper fixed-pins the toggle above the panel (see styles.css); in-flow otherwise.
            <div
              data-workspace-tools-pinned-sidebar-toggle={
                workspaceToolsChromePinned ? "" : undefined
              }
              className="mr-1"
            >
              <ThreadSidebarToggleButton />
            </div>
          )
        ) : null}
        {showThreadSidebarToggle && pinSidebarToggleOnDarwin ? (
          <div
            className={cn(
              "h-7 shrink-0 overflow-hidden",
              DESKTOP_SHELL_LAYOUT_TRANSITION,
              threadSidebarOpen ? "mr-0 w-0" : "mr-1 w-7",
            )}
            aria-hidden
          />
        ) : null}
        {onNewThread && showThreadSidebarToggle ? (
          // While the tools panel is full screen the outer wrapper fixed-pins the button above the
          // panel (see styles.css). position:fixed takes the inner width slot out of the leading
          // flex, so an in-flow ghost keeps the breadcrumb from snapping into that gap on frame 1.
          <>
            <div
              data-workspace-tools-pinned-new-thread={workspaceToolsChromePinned ? "" : undefined}
            >
              <div
                className={cn(
                  "shrink-0 overflow-hidden",
                  DESKTOP_SHELL_LAYOUT_TRANSITION,
                  threadSidebarOpen
                    ? "pointer-events-none mr-0 w-0 opacity-0"
                    : "mr-1 w-7 opacity-100",
                )}
                aria-hidden={threadSidebarOpen}
              >
                <Tooltip delayDuration={300} disableHoverableContent>
                  <TooltipTrigger asChild>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className={DESKTOP_CHROME_TOGGLE_ICON_BTN}
                      onClick={onNewThread}
                      disabled={newThreadBusy}
                      tabIndex={threadSidebarOpen ? -1 : undefined}
                      aria-label={t("threadSidebar.newThread")}
                    >
                      <Plus className="size-3.5" aria-hidden strokeWidth={1.75} />
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent side="top" align="center" sideOffset={4}>
                    {t("threadSidebar.newThread")} <NewThreadShortcutKbd />
                  </TooltipContent>
                </Tooltip>
              </div>
            </div>
            {workspaceToolsChromePinned && !threadSidebarOpen ? (
              <div
                className={cn(
                  "mr-1 h-7 w-7 shrink-0 overflow-hidden",
                  DESKTOP_SHELL_LAYOUT_TRANSITION,
                )}
                aria-hidden
              />
            ) : null}
          </>
        ) : null}
        {trimmedSessionTitle || renamingTitle ? (
          // The full-screen tools panel covers the conversation column; fade the breadcrumb out for
          // the same 300ms instead of letting the column's overflow clip it mid-flight.
          <div
            aria-hidden={workspaceToolsFullScreen}
            inert={workspaceToolsFullScreen}
            className={cn(
              "flex min-w-0 flex-1 items-center",
              "transition-opacity duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none",
              workspaceToolsFullScreen && "pointer-events-none opacity-0",
            )}
          >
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
          </div>
        ) : null}
      </div>
      {showTrailingActions ? (
        // Covered by the full-screen tools panel: fade the pane menu and workspace toggle out with
        // the same 300ms curve (and keep them unfocusable) until the reverse flight starts.
        <div
          aria-hidden={workspaceToolsFullScreen}
          inert={workspaceToolsFullScreen}
          className={cn(
            "flex shrink-0 items-center gap-1",
            "transition-opacity duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none",
            workspaceToolsFullScreen && "pointer-events-none opacity-0",
          )}
          data-no-pane-drag
        >
          {showSplitMenu ? (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className={DESKTOP_CHROME_TOGGLE_ICON_BTN}
                  aria-label={t("app.conversationPaneMenu")}
                >
                  <Ellipsis
                    className="size-3.5 text-muted-foreground"
                    aria-hidden
                    strokeWidth={1.75}
                  />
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
                <div className="p-1">
                  {showSideChat ? (
                    <DropdownMenuItem className="gap-2" onSelect={() => onSideChat?.()}>
                      <MessageCircle className="size-3.5 shrink-0" aria-hidden strokeWidth={1.75} />
                      <span>{t("app.sideChat")}</span>
                    </DropdownMenuItem>
                  ) : null}
                  <DropdownMenuItem className="gap-2" onSelect={() => onSplit?.()}>
                    <SquareSplitHorizontal
                      className="size-3.5 shrink-0"
                      aria-hidden
                      strokeWidth={1.75}
                    />
                    <span>{t("app.splitRight")}</span>
                    <DropdownMenuShortcut>{splitRightShortcutLabel}</DropdownMenuShortcut>
                  </DropdownMenuItem>
                  <DropdownMenuItem className="gap-2" onSelect={() => onSplitVertical?.()}>
                    <SquareSplitVertical
                      className="size-3.5 shrink-0"
                      aria-hidden
                      strokeWidth={1.75}
                    />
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
                    <div className="p-1">
                      {onTogglePinSession ? (
                        <DropdownMenuItem
                          className="gap-2"
                          onSelect={() => {
                            void onTogglePinSession(trimmedRenameSessionId, !sessionPinned);
                          }}
                        >
                          {sessionPinned ? (
                            <PinSlash
                              className="size-3.5 shrink-0"
                              aria-hidden
                              strokeWidth={1.75}
                            />
                          ) : (
                            <Pin className="size-3.5 shrink-0" aria-hidden strokeWidth={1.75} />
                          )}
                          <span>{togglePinLabel}</span>
                        </DropdownMenuItem>
                      ) : null}
                      <DropdownMenuItem
                        className="gap-2"
                        disabled={renameSessionBusy || conversationBusy}
                        title={
                          conversationBusy ? t("threadSidebar.cannotRenameBusyThread") : undefined
                        }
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
                    <div className="p-1">
                      <DropdownMenuItem
                        variant="destructive"
                        className="gap-2"
                        disabled={deleteSessionBusy || conversationBusy}
                        title={
                          conversationBusy ? t("threadSidebar.cannotDeleteBusyThread") : undefined
                        }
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
          ) : null}
          {showWorkspaceToggle ? (
            <Tooltip delayDuration={300} disableHoverableContent>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className={DESKTOP_CHROME_TOGGLE_ICON_BTN}
                  onClick={onToggleWorkspaceTools}
                  aria-label={workspaceToolsOpen ? t("app.collapseTools") : t("app.expandTools")}
                  aria-expanded={workspaceToolsOpen}
                  {...(workspaceToolsOpen ? { "aria-controls": "workspace-tools-panel" } : {})}
                >
                  {workspaceToolsOpen ? (
                    <SidebarRight className="size-3.5" aria-hidden strokeWidth={1.75} />
                  ) : (
                    <SidebarRightCollapsed className="size-3.5" aria-hidden strokeWidth={1.75} />
                  )}
                </Button>
              </TooltipTrigger>
              <TooltipContent
                side="top"
                align={workspaceToolsOpen ? "center" : "end"}
                sideOffset={4}
              >
                {workspaceToolsOpen ? t("app.collapseTools") : t("app.expandTools")}{" "}
                <WorkspaceToolsShortcutKbd />
              </TooltipContent>
            </Tooltip>
          ) : null}
        </div>
      ) : null}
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
    </div>
  );
}
