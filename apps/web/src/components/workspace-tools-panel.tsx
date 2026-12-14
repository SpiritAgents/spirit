import { getElectronShellBridge } from "@/adapters/electron";
import { openExtensionDetails } from "@/lib/extension-navigation";
import { Globe } from "@spiritagent/icons/globe";
import { Plus } from "@spiritagent/icons/plus";
import { resizeCursor, useDragResizeCursor } from "@spiritagent/ui/resize-cursor";
import {
  Suspense,
  lazy,
  memo,
  useCallback,
  useMemo,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type Dispatch,
  type SetStateAction,
} from "react";
import { useTranslation } from "react-i18next";

import { FileText, GitBranch, Maximize2, Minimize2, Plug, Terminal } from "lucide-react";
import {
  NewToolTabShortcutKbd,
  WorkspaceToolsFullScreenShortcutKbd,
} from "@/components/layout/desktop-shortcut-kbds";
import { AlertDialog } from "@spiritagent/ui/alert-dialog";
import { Button } from "@spiritagent/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@spiritagent/ui/dropdown-menu";
import { ScrollArea } from "@spiritagent/ui/scroll-area";
import { Tooltip, TooltipContent, TooltipTrigger } from "@spiritagent/ui/tooltip";
import { RovingFocusGroup } from "@spiritagent/ui/roving-focus-group";
import { WorkspaceToolTabChip } from "@/components/workspace-tool-tab-chip";

const WorkspaceGitTab = lazy(() =>
  import("@/components/workspace-git-tab").then((mod) => ({ default: mod.WorkspaceGitTab })),
);

const WorkspaceFilesTab = lazy(() =>
  import("@/components/workspace-files-tab").then((mod) => ({ default: mod.WorkspaceFilesTab })),
);
const WorkspaceTerminalTab = lazy(() =>
  import("@/components/workspace-terminal-tab").then((mod) => ({
    default: mod.WorkspaceTerminalTab,
  })),
);
const WorkspaceTaskTerminalTab = lazy(() =>
  import("@/components/workspace-task-terminal-tab").then((mod) => ({
    default: mod.WorkspaceTaskTerminalTab,
  })),
);
import { WorkspaceToolsFloatingComposer } from "@/components/workspace-tools-floating-composer";
import { ExtensionTabHost } from "@/components/extension-tab-host";
import { ExtensionTabIcon } from "@/components/extension-tab-icon";
import {
  DESKTOP_OVERLAY_LIST_DROPDOWN_SURFACE,
  DESKTOP_OVERLAY_LIST_ITEM,
  DESKTOP_OVERLAY_LIST_LIST_GAP,
  DESKTOP_OVERLAY_LIST_LIST_PADDING,
  DESKTOP_PANE_SPLIT_LINE_CLASS,
  instantHoverMotionClass,
} from "@/lib/desktop-chrome";
import { desktopTranslucencyTintClass } from "@/lib/desktop-translucency-surface";
import {
  WORKSPACE_TOOLS_DEFAULT_WIDTH_RATIO,
  WORKSPACE_TOOLS_MIN_WIDTH_PX,
  WORKSPACE_TOOLS_WIDTH_CSS_PROPERTY,
  computeWorkspaceToolsMaxWidthPx,
  workspaceToolsShellWidthExpression,
  workspaceToolsShellWidthWhenOpen,
  workspaceToolsWidthExpression,
  writeWorkspaceToolsWidthRatio,
} from "@/lib/layout-prefs";

import { cn } from "@spiritagent/ui/cn";
import { computeWindowSplitterNextValue } from "@/lib/window-splitter-keyboard";
import {
  registerWorkspaceNewToolTabShortcut,
  unregisterWorkspaceNewToolTabShortcut,
} from "@/lib/workspace-new-tool-tab-shortcut-bridge";
import {
  consumeFocusWorkspaceToolsPanelOnOpen,
  useWorkspaceToolsChromeActions,
  useWorkspaceToolsChromeFullScreen,
  useWorkspaceToolsChromeOpen,
  useWorkspaceToolsChromeWidthFlight,
  useWorkspaceToolsNewThreadChrome,
} from "@/contexts/workspace-tools-chrome-context";
import { useThreadSidebarChrome } from "@/contexts/thread-sidebar-chrome-context";
import { useMcpAppWorkspaceTabBridge } from "@/contexts/mcp-app-contexts";
import { setWorkspacePanelRegionActive } from "@/lib/desktop-keyboard-shortcut-eligibility";
import { isDarwinElectronShell } from "@/lib/desktop-shell";
import { useIsRtl } from "@/lib/direction";

import { useDarwinWindowFullscreen } from "@/hooks/useDarwinWindowFullscreen";
import { useWorkspaceToolsShellHorizontalDivider } from "@spiritagent/ui/rendering/use-workspace-tools-shell-horizontal-divider";
import { WORKSPACE_TOOL_TABS_SHELL_DIVIDER_ATTR } from "@spiritagent/ui/rendering/workspace-tools-panel-edge";
import type { EditorFileTarget, WorkspaceEditorViewMode } from "@/lib/workspace-editor-navigation";
import { resolveWorkspaceFilesTabIcon } from "@spiritagent/ui/rendering/workspace-explorer-icon";
import {
  addWorkspaceToolTab,
  createExtensionWorkspaceToolTab,
  isWorkspaceToolTabKind,
  isWorkspaceToolTabVisibleInContext,
  closeWorkspaceToolTab,
  workspaceTerminalChipDisplayName,
  workspaceToolTabLabel,
  type WorkspaceToolTab,
  type WorkspaceToolTabKind,
} from "@/lib/workspace-tool-tabs";
import { getTaskTerminal, shouldConfirmTaskTabClose } from "@/lib/task-terminal-registry";
import { terminateTaskTerminalInstance } from "@/lib/task-run-service";
import {
  collectExtensionTabContributions,
  extensionTabDisplayName,
  resolveExtensionTabScope,
  type ExtensionTabContribution,
} from "@/lib/extension-tab-contributions";
import type {
  DesktopGitSnapshot,
  DesktopExtensionListItem,
  WorkspaceContentInvalidation,
  GitHistorySnapshot,
  GitWorkingTreeSnapshot,
  SubmitGitChipRequest,
  PlanSnapshot,
  ReadGitHistoryRequest,
  WorkspaceExplorerListResult,
  WorkspaceReadTextFileResult,
  WriteHostTextFileRequest,
  WriteWorkspaceTextFileRequest,
} from "@spiritagent/api/types";

export type { WorkspaceToolTab, WorkspaceToolTabKind };

const TAB_KIND_META: Record<WorkspaceToolTabKind, { labelKey: string; icon: typeof FileText }> = {
  files: { labelKey: "workspace.files", icon: FileText },
  terminal: { labelKey: "workspace.terminal", icon: Terminal },
  git: { labelKey: "workspace.gitTab", icon: GitBranch },
  task: { labelKey: "workspace.taskTab", icon: Terminal },
};

const McpAppWorkspaceTabHost = memo(function McpAppWorkspaceTabHost({
  instanceKey,
  appKey,
}: {
  instanceKey: string;
  appKey: string;
}) {
  const bridge = useMcpAppWorkspaceTabBridge();
  const handleRef = useCallback(
    (node: HTMLDivElement | null) => {
      bridge?.setTabHostElement(instanceKey, node);
    },
    [bridge, instanceKey],
  );
  return <div ref={handleRef} data-spirit-mcp-app-tab-host={appKey} className="h-full w-full" />;
});

export type WorkspaceToolsDockProps = {
  /** Resolved workspace root path; empty string while not ready */
  workspaceRoot: string;
  sessionKey?: string;
  extensionsList?: readonly DesktopExtensionListItem[];
  onExtensionTabRequest?: (request: {
    extensionId: string;
    contributionId: string;
    instanceId: string;
    method: string;
    params?: unknown;
  }) => Promise<unknown>;
  onExtensionTabChrome?: (request: {
    extensionId: string;
    instanceId: string;
    patch: import("@spiritagent/api/types").DesktopExtensionTabChromePatch;
  }) => Promise<void>;
  subscribeExtensionTabEvents?: (
    callback: (event: import("@spiritagent/api/types").DesktopExtensionTabEvent) => void,
  ) => () => void;
  onExtensionWebView?: (
    request: import("@spiritagent/api/types").DesktopExtensionWebViewRequest,
  ) => Promise<unknown>;
  subscribeExtensionWebViewEvents?: (
    callback: (event: import("@spiritagent/api/types").DesktopExtensionWebViewEvent) => void,
  ) => () => void;
  listExplorerChildren: (relativePath: string) => Promise<WorkspaceExplorerListResult>;
  readWorkspaceTextFile: (relativePath: string) => Promise<WorkspaceReadTextFileResult>;
  writeWorkspaceTextFile: (request: WriteWorkspaceTextFileRequest) => Promise<void>;
  readHostTextFile: (absolutePath: string) => Promise<WorkspaceReadTextFileResult>;
  writeHostTextFile: (request: WriteHostTextFileRequest) => Promise<void>;
  readManagedImagePreviewDataUrl?: (reference: string) => Promise<string | null>;
  readLocalImagePreviewDataUrl?: (filePath: string) => Promise<string | null>;
  readLocalVideoPreviewUrl?: (filePath: string) => Promise<string | null>;
  plan: PlanSnapshot;
  onStartImplementing?: () => void;
  startImplementingDisabled?: boolean;
  autoRevealPlanNonce?: number;
  /** Only this files tab responds to Plan auto-expansion */
  planRevealTabId?: string | null;
  autoRevealFileNonce?: number;
  fileRevealTabId?: string | null;
  fileRevealPath?: string;
  fileRevealAbsolutePath?: string;
  fileRevealScope?: EditorFileTarget["scope"];
  fileRevealViewMode?: WorkspaceEditorViewMode;
  fileRevealDirectoryOnly?: boolean;
  fileRevealLine?: number | null;
  fileRevealColumn?: number | null;
  searchWorkspaceContent?: (
    request: import("@spiritagent/api/types").WorkspaceContentSearchRequest,
  ) => Promise<import("@spiritagent/api/types").WorkspaceContentSearchResult>;

  onOpenWorkspaceFile?: (
    relativePath: string,
    options?: { viewMode?: WorkspaceEditorViewMode },
  ) => void;
  onOpenWorkspaceFileInNewTab?: (
    relativePath: string,
    options?: { viewMode?: WorkspaceEditorViewMode },
  ) => void;
  tabs: WorkspaceToolTab[];
  activeTabId: string;
  onTabsChange: Dispatch<SetStateAction<WorkspaceToolTab[]>>;
  onActiveTabIdChange(id: string): void;
  onBrowserElementPicked?: (
    attachment: import("@spiritagent/ui/composer").BrowserElementAttachment,
  ) => void;
  onPrDiffAddToThread?: (attachment: import("@spiritagent/ui/composer").PrDiffAttachment) => void;
  onTerminalAddToThread?: (
    attachment: import("@spiritagent/ui/composer").TerminalSnippetAttachment,
  ) => void;
  onFileSnippetAddToThread?: (
    attachment: import("@spiritagent/ui/composer").FileSnippetAttachment,
  ) => void;
  onWorkspaceFileAddToThread?: (relativePath: string, sourceTabId?: string) => void;
  onGitCommitAddToThread?: (
    attachment: import("@spiritagent/ui/composer").GitCommitAttachment,
  ) => void;
  /** True on the Electron desktop host where Desktop extensions can contribute tabs. */
  browserTabEnabled?: boolean;

  /** Right panel width as a proportion of the viewport. */
  widthRatio: number;
  minWidthPx?: number;
  maxWidthPx?: number;
  onWidthRatioChange(next: number): void;
  gitSnapshot?: DesktopGitSnapshot;
  workspaceContentInvalidation?: WorkspaceContentInvalidation;
  gitChipBusy?: boolean;
  readGitWorkingTree: () => Promise<GitWorkingTreeSnapshot>;
  readGitHistory: (request?: ReadGitHistoryRequest) => Promise<GitHistorySnapshot>;
  readGitCommitMessage: (
    request: import("@spiritagent/api/types").ReadGitCommitMessageRequest,
  ) => Promise<import("@spiritagent/api/types").GitCommitMessageSnapshot>;
  submitGitChip: (request: SubmitGitChipRequest) => Promise<boolean>;
  className?: string;
  /** Windows Mica / macOS Vibrancy: forwarded to nested surfaces; the panel shell uses the solid main-area background. */
  useTranslucency?: boolean;
  /** AI completion in the workspace Monaco editor; defaults to true. */
  codeCompletionEnabled?: boolean;
};

type WorkspaceToolsDockContentProps = Omit<
  WorkspaceToolsDockProps,
  "widthRatio" | "minWidthPx" | "maxWidthPx" | "onWidthRatioChange" | "className"
> & {
  isResizing: boolean;
};

type WorkspaceToolsDockShellProps = Pick<
  WorkspaceToolsDockProps,
  | "widthRatio"
  | "minWidthPx"
  | "maxWidthPx"
  | "onWidthRatioChange"
  | "className"
  | "useTranslucency"
> & {
  contentProps: WorkspaceToolsDockContentProps;
};

function WorkspaceToolsDockInner(props: WorkspaceToolsDockProps) {
  const {
    widthRatio,
    minWidthPx,
    maxWidthPx,
    onWidthRatioChange,
    className,
    useTranslucency,
    ...contentProps
  } = props;
  const [isResizing, setIsResizing] = useState(false);

  return (
    <WorkspaceToolsDockShell
      widthRatio={widthRatio}
      minWidthPx={minWidthPx}
      maxWidthPx={maxWidthPx}
      onWidthRatioChange={onWidthRatioChange}
      className={className}
      useTranslucency={useTranslucency}
      isResizing={isResizing}
      onResizingChange={setIsResizing}
      contentProps={{ ...contentProps, isResizing, useTranslucency }}
    />
  );
}

function WorkspaceToolsDockShell({
  widthRatio,
  minWidthPx = WORKSPACE_TOOLS_MIN_WIDTH_PX,
  maxWidthPx: maxWidthPxProp,
  onWidthRatioChange,
  className,
  useTranslucency = false,
  isResizing: _isResizing,
  onResizingChange,
  contentProps,
}: WorkspaceToolsDockShellProps & {
  isResizing: boolean;
  onResizingChange: (resizing: boolean) => void;
}) {
  const { t } = useTranslation();
  const isRtl = useIsRtl();
  const open = useWorkspaceToolsChromeOpen();
  const fullScreen = useWorkspaceToolsChromeFullScreen();
  const widthFlight = useWorkspaceToolsChromeWidthFlight();
  const {
    open: threadSidebarOpen,
    effectiveWidthPx: threadSidebarWidthPx,
    compactViewport,
  } = useThreadSidebarChrome();
  // Fill mode: split/aside track the shell's (possibly animating) width instead of fixed px, so
  // full-screen flights and the settled 100% state never show a full shell with underfilled content.
  const fillMode = fullScreen || widthFlight !== null;
  const sidebarOccupiedWidthPx = !compactViewport && threadSidebarOpen ? threadSidebarWidthPx : 0;
  const dragRef = useRef<{ startX: number; startWidth: number } | null>(null);
  const dragCursor = useDragResizeCursor();
  const shellRef = useRef<HTMLDivElement>(null);
  const asideRef = useRef<HTMLElement>(null);
  const latestWidthPxRef = useRef(0);

  useEffect(() => {
    if ((!open && !fullScreen) || !consumeFocusWorkspaceToolsPanelOnOpen()) {
      return;
    }
    asideRef.current?.focus({ preventScroll: true });
    setWorkspacePanelRegionActive(true);
  }, [open, fullScreen]);
  const [viewportMaxWidthPx, setViewportMaxWidthPx] = useState(() =>
    computeWorkspaceToolsMaxWidthPx(undefined, sidebarOccupiedWidthPx),
  );
  const maxWidthPx = Math.max(minWidthPx, maxWidthPxProp ?? viewportMaxWidthPx);
  const widthPx = Math.min(
    maxWidthPx,
    Math.max(minWidthPx, Math.round(window.innerWidth * widthRatio)),
  );

  useEffect(() => {
    if (maxWidthPxProp !== undefined) {
      return;
    }
    const onWindowResize = () => {
      setViewportMaxWidthPx(computeWorkspaceToolsMaxWidthPx(undefined, sidebarOccupiedWidthPx));
    };
    onWindowResize();
    window.addEventListener("resize", onWindowResize);
    return () => window.removeEventListener("resize", onWindowResize);
  }, [maxWidthPxProp, sidebarOccupiedWidthPx]);

  useEffect(() => {
    if (!open) {
      onResizingChange(false);
    }
  }, [open, onResizingChange]);

  const clampWidth = useCallback(
    (value: number) =>
      Math.min(
        Math.max(
          minWidthPx,
          maxWidthPxProp ?? computeWorkspaceToolsMaxWidthPx(undefined, sidebarOccupiedWidthPx),
        ),
        Math.max(minWidthPx, value),
      ),
    [minWidthPx, maxWidthPxProp, sidebarOccupiedWidthPx],
  );

  const applyDragWidthPx = useCallback(
    (next: number) => {
      shellRef.current?.style.setProperty(
        WORKSPACE_TOOLS_WIDTH_CSS_PROPERTY,
        workspaceToolsWidthExpression(next / window.innerWidth, minWidthPx, maxWidthPxProp),
      );
    },
    [minWidthPx, maxWidthPxProp],
  );

  const onResizePointerDown = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      // No docked-width dragging while full screen or mid-flight; the full-screen width is never
      // written back to the docked ratio.
      if (fillMode || !asideRef.current) {
        return;
      }
      event.preventDefault();
      onResizingChange(true);
      const currentWidthPx = asideRef.current.getBoundingClientRect().width;
      dragRef.current = { startX: event.clientX, startWidth: currentWidthPx };
      latestWidthPxRef.current = currentWidthPx;
      applyDragWidthPx(currentWidthPx);
      dragCursor.start(
        resizeCursor(currentWidthPx, minWidthPx, maxWidthPx, isRtl ? "right" : "left"),
      );
      event.currentTarget.setPointerCapture(event.pointerId);
    },
    [applyDragWidthPx, dragCursor, fillMode, isRtl, maxWidthPx, minWidthPx, onResizingChange],
  );

  const onResizePointerMove = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      const drag = dragRef.current;
      if (!drag || fillMode) {
        return;
      }
      const delta = isRtl ? event.clientX - drag.startX : drag.startX - event.clientX;
      const next = clampWidth(drag.startWidth + delta);
      dragCursor.update(resizeCursor(next, minWidthPx, maxWidthPx, isRtl ? "right" : "left"));
      latestWidthPxRef.current = next;
      applyDragWidthPx(next);
    },
    [applyDragWidthPx, clampWidth, dragCursor, fillMode, isRtl, maxWidthPx, minWidthPx],
  );

  const endResize = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      dragCursor.end();
      onResizingChange(false);
      if (dragRef.current) {
        const nextRatio = latestWidthPxRef.current / window.innerWidth;
        onWidthRatioChange(nextRatio);
        writeWorkspaceToolsWidthRatio(nextRatio);
      }
      dragRef.current = null;
      try {
        event.currentTarget.releasePointerCapture(event.pointerId);
      } catch {
        // Already released or no capture
      }
    },
    [dragCursor, onResizingChange, onWidthRatioChange],
  );

  const commitWidthPx = useCallback(
    (nextPx: number) => {
      const clamped = clampWidth(nextPx);
      const viewportWidth = Math.max(1, window.innerWidth);
      const nextRatio = clamped / viewportWidth;
      latestWidthPxRef.current = clamped;
      applyDragWidthPx(clamped);
      onWidthRatioChange(nextRatio);
      writeWorkspaceToolsWidthRatio(nextRatio);
    },
    [applyDragWidthPx, clampWidth, onWidthRatioChange],
  );

  const onResizeKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>) => {
      if (
        fillMode ||
        !open ||
        event.defaultPrevented ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey
      ) {
        return;
      }
      const defaultWidthPx = Math.round(window.innerWidth * WORKSPACE_TOOLS_DEFAULT_WIDTH_RATIO);
      const next = computeWindowSplitterNextValue(event.key, event.shiftKey, {
        orientation: "vertical",
        value: widthPx,
        min: minWidthPx,
        max: maxWidthPx,
        step: 16,
        largeStep: 48,
        defaultValue: defaultWidthPx,
        invert: !isRtl,
      });
      if (next === null) {
        return;
      }
      event.preventDefault();
      commitWidthPx(next);
    },
    [commitWidthPx, fillMode, isRtl, maxWidthPx, minWidthPx, open, widthPx],
  );

  const onResizeDoubleClick = useCallback(() => {
    if (fillMode || !open) {
      return;
    }
    commitWidthPx(Math.round(window.innerWidth * WORKSPACE_TOOLS_DEFAULT_WIDTH_RATIO));
  }, [commitWidthPx, fillMode, open]);

  // Full screen: the enter flight transitions between definite px endpoints (a percentage would be
  // cyclic against the content-sized dock wrapper), then settles to 100% so window resizes follow.
  const enterFlightPx = widthFlight?.kind === "enter" ? widthFlight.targetPx : null;
  const dockedWidth = `var(${WORKSPACE_TOOLS_WIDTH_CSS_PROPERTY})`;
  const shellWidth = fullScreen
    ? enterFlightPx !== null
      ? `${enterFlightPx}px`
      : "100%"
    : workspaceToolsShellWidthWhenOpen(open, dockedWidth);

  return (
    <div
      id="workspace-tools-panel-shell"
      ref={shellRef}
      data-workspace-tools-open={open ? "true" : "false"}
      className={cn(
        // Viewport units follow native zoom without a React width update or permanent transition.
        // Expand/collapse/full-screen is handled by the chrome context, which temporarily
        // writes a transition before changing the width.
        "flex h-full min-h-0 shrink-0 flex-row self-stretch overflow-hidden",
        className,
      )}
      style={
        {
          width: shellWidth,
          [WORKSPACE_TOOLS_WIDTH_CSS_PROPERTY]: workspaceToolsWidthExpression(
            widthRatio,
            minWidthPx,
            maxWidthPxProp,
          ),
        } as CSSProperties
      }
    >
      <div
        data-workspace-tools-split
        className={cn(
          "relative flex h-full min-h-0 flex-row self-stretch",
          fillMode ? "min-w-0 flex-1" : "shrink-0",
          !open && "pointer-events-none select-none",
        )}
        style={{ width: fillMode ? undefined : workspaceToolsShellWidthExpression(dockedWidth) }}
        aria-hidden={!open}
        inert={!open}
      >
        <div
          role="separator"
          tabIndex={open && !fillMode ? 0 : -1}
          aria-orientation="vertical"
          aria-label={t("workspace.resizeToolsWidth")}
          aria-valuenow={widthPx}
          aria-valuemin={minWidthPx}
          aria-valuemax={maxWidthPx}
          aria-hidden={fillMode || undefined}
          className={cn(
            "group z-10 shrink-0 touch-none select-none outline-none",
            "before:absolute before:inset-y-0 before:-start-1 before:w-3 before:content-['']",
            "transition-opacity duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none",
            // fillMode: overlay the panel's start edge so the 1px slot does not sit next to the
            // sidebar hairline. opacity-0 still leaves an in-flow w-px hole that shows the
            // window material under translucency and reads as a thicker divider.
            fillMode ? "absolute inset-y-0 start-0 w-px" : "relative w-px",
            fullScreen && "opacity-0",
            fillMode && "pointer-events-none",
            desktopTranslucencyTintClass(useTranslucency),
          )}
          style={{
            cursor: resizeCursor(widthPx, minWidthPx, maxWidthPx, isRtl ? "right" : "left"),
          }}
          onPointerDown={onResizePointerDown}
          onPointerMove={onResizePointerMove}
          onPointerUp={endResize}
          onPointerCancel={endResize}
          onKeyDown={onResizeKeyDown}
          onDoubleClick={onResizeDoubleClick}
        >
          <div
            className={cn(
              "pointer-events-none absolute inset-y-0 start-0 w-px",
              DESKTOP_PANE_SPLIT_LINE_CLASS,
            )}
            aria-hidden
          />
        </div>

        <aside
          id="workspace-tools-panel"
          ref={asideRef}
          tabIndex={-1}
          data-spirit-surface="workspace-panel"
          className={cn(
            "flex h-full min-h-0 min-w-0 flex-col overflow-hidden text-foreground outline-none",
            fillMode ? "flex-1" : "shrink-0",
            desktopTranslucencyTintClass(useTranslucency),
          )}
          style={{ width: fillMode ? undefined : dockedWidth }}
          aria-label={t("workspace.workspaceTools")}
        >
          <WorkspaceToolsDockContent {...contentProps} />
        </aside>
      </div>
    </div>
  );
}

const WorkspaceToolsDockContent = memo(function WorkspaceToolsDockContent({
  workspaceRoot,
  sessionKey = "",
  extensionsList = [],
  onExtensionTabRequest,
  onExtensionTabChrome,
  subscribeExtensionTabEvents,
  onExtensionWebView,
  subscribeExtensionWebViewEvents,
  listExplorerChildren,
  readWorkspaceTextFile,
  writeWorkspaceTextFile,
  readHostTextFile,
  writeHostTextFile,
  readManagedImagePreviewDataUrl,
  readLocalImagePreviewDataUrl,
  readLocalVideoPreviewUrl,
  plan,
  onStartImplementing,
  startImplementingDisabled = false,
  autoRevealPlanNonce = 0,
  planRevealTabId = null,
  autoRevealFileNonce = 0,
  fileRevealTabId = null,
  fileRevealPath = "",
  fileRevealAbsolutePath = "",
  fileRevealScope = "workspace",
  fileRevealViewMode = "edit",
  fileRevealDirectoryOnly = false,
  fileRevealLine = null,
  fileRevealColumn = null,
  searchWorkspaceContent,

  onOpenWorkspaceFile,
  onOpenWorkspaceFileInNewTab,
  tabs,
  activeTabId,
  onTabsChange,
  onActiveTabIdChange,
  onBrowserElementPicked,
  onPrDiffAddToThread,
  onTerminalAddToThread,
  onFileSnippetAddToThread,
  onWorkspaceFileAddToThread,
  onGitCommitAddToThread,
  browserTabEnabled = false,

  gitSnapshot,
  workspaceContentInvalidation,
  gitChipBusy = false,
  readGitWorkingTree,
  readGitHistory,
  readGitCommitMessage,
  submitGitChip,
  useTranslucency = false,
  codeCompletionEnabled = true,
  isResizing,
}: WorkspaceToolsDockContentProps) {
  const { t, i18n } = useTranslation();
  const {
    openTools,
    setOpen: setWorkspaceToolsOpen,
    toggleFullScreen,
  } = useWorkspaceToolsChromeActions();
  const mcpAppTabBridge = useMcpAppWorkspaceTabBridge();
  const workspaceToolsOpen = useWorkspaceToolsChromeOpen();
  const workspaceToolsFullScreen = useWorkspaceToolsChromeFullScreen();
  const hasNewThreadChrome = useWorkspaceToolsNewThreadChrome();
  const { open: threadSidebarOpen, compactViewport } = useThreadSidebarChrome();
  const darwinElectron = isDarwinElectronShell();
  const darwinWindowFullscreen = useDarwinWindowFullscreen(darwinElectron);
  const pinSidebarToggleOnDarwin = darwinElectron && !darwinWindowFullscreen;
  const workspaceToolsOpenRef = useRef(workspaceToolsOpen);
  useLayoutEffect(() => {
    workspaceToolsOpenRef.current = workspaceToolsOpen;
  }, [workspaceToolsOpen]);

  /** Mount the terminal only after the user first switches to the Terminal tab (so the default tab does not trigger node-pty); keep it mounted after switching away. */
  const [mountedTerminalTabIds, setMountedTerminalTabIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [planTabIds, setPlanTabIds] = useState<ReadonlySet<string>>(() => new Set());
  const [pendingCloseTabId, setPendingCloseTabId] = useState<string | null>(null);
  const [pendingTaskClose, setPendingTaskClose] = useState<{ tabId: string; label: string } | null>(
    null,
  );
  const [taskCloseDialogOpen, setTaskCloseDialogOpen] = useState(false);
  const [addToolTabMenuOpen, setAddToolTabMenuOpen] = useState(false);
  const extensionContributions = useMemo(
    () =>
      browserTabEnabled ? collectExtensionTabContributions(extensionsList, i18n.language) : [],
    [browserTabEnabled, extensionsList, i18n.language],
  );
  const isTabVisible = useCallback(
    (item: WorkspaceToolTab) => {
      if (!isWorkspaceToolTabVisibleInContext(item, { workspaceRoot, sessionKey })) {
        return false;
      }
      if (item.kind === "extension") {
        return extensionContributions.some(
          (candidate) =>
            candidate.extension.id === item.extensionId &&
            candidate.contribution.id === item.contributionId,
        );
      }
      return true;
    },
    [extensionContributions, sessionKey, workspaceRoot],
  );
  const visibleTabs = useMemo(() => tabs.filter(isTabVisible), [isTabVisible, tabs]);
  const toolTabsBarRef = useRef<HTMLDivElement>(null);

  useWorkspaceToolsShellHorizontalDivider(
    toolTabsBarRef,
    {
      enabled: visibleTabs.length > 0,
      edge: "bottom",
      dividerAttr: WORKSPACE_TOOL_TABS_SHELL_DIVIDER_ATTR,
    },
    [visibleTabs.length, activeTabId],
  );

  useEffect(() => {
    registerWorkspaceNewToolTabShortcut({
      open() {
        if (!workspaceToolsOpenRef.current) {
          openTools();
        }
        setAddToolTabMenuOpen(true);
      },
    });
    return () => {
      unregisterWorkspaceNewToolTabShortcut();
    };
  }, [openTools]);

  const activeTab = useMemo(() => tabs.find((tab) => tab.id === activeTabId), [activeTabId, tabs]);

  if (isWorkspaceToolTabKind(activeTab, "terminal") || isWorkspaceToolTabKind(activeTab, "task")) {
    if (!mountedTerminalTabIds.has(activeTabId)) {
      const next = new Set(mountedTerminalTabIds);
      next.add(activeTabId);
      setMountedTerminalTabIds(next);
    }
  }

  const canEmbedTerminal = Boolean(getElectronShellBridge());

  const handleAddTab = useCallback(
    (kind: WorkspaceToolTabKind) => {
      if (kind === "terminal" && !canEmbedTerminal) {
        return;
      }
      const next = addWorkspaceToolTab(tabs, kind);
      onTabsChange(next.tabs);
      onActiveTabIdChange(next.activeId);
    },
    [canEmbedTerminal, onActiveTabIdChange, onTabsChange, tabs],
  );

  const handleAddExtensionTab = useCallback(
    ({ extension, contribution }: ExtensionTabContribution) => {
      const scope = resolveExtensionTabScope({
        defaultScope: contribution.defaultScope,
        workspaceRoot,
        sessionKey,
      });
      const tab = createExtensionWorkspaceToolTab({
        extensionId: extension.id,
        contributionId: contribution.id,
        scope,
        icon: contribution.icon,
      });
      onTabsChange([...tabs, tab]);
      onActiveTabIdChange(tab.id);
    },
    [onActiveTabIdChange, onTabsChange, sessionKey, tabs, workspaceRoot],
  );

  const handleOpenExtensionContribution = useCallback(
    (entry: ExtensionTabContribution) => {
      const authorization = entry.extension.authorizations?.find(
        (item) => item.id === entry.contribution.authorization,
      );
      if (entry.contribution.authorization && authorization?.configured !== true) {
        openExtensionDetails(entry.extension.id);
        return;
      }
      handleAddExtensionTab(entry);
    },
    [handleAddExtensionTab],
  );

  const performCloseTab = useCallback(
    (closeId: string) => {
      const closing = tabs.find((item) => item.id === closeId);
      if (closing?.kind === "mcp-app") {
        mcpAppTabBridge?.notifyTabClosedByUser(closing.instanceKey);
      }
      const next = closeWorkspaceToolTab(tabs, activeTabId, closeId);
      onTabsChange(next.tabs);
      onActiveTabIdChange(next.activeId);
      setMountedTerminalTabIds((prev) => {
        if (!prev.has(closeId)) {
          return prev;
        }
        const updated = new Set(prev);
        updated.delete(closeId);
        return updated;
      });
      setPlanTabIds((prev) => {
        if (!prev.has(closeId)) {
          return prev;
        }
        const updated = new Set(prev);
        updated.delete(closeId);
        return updated;
      });
      if (!next.tabs.some(isTabVisible)) {
        setWorkspaceToolsOpen(false);
      }
    },
    [
      activeTabId,
      isTabVisible,
      mcpAppTabBridge,
      onActiveTabIdChange,
      onTabsChange,
      setWorkspaceToolsOpen,
      tabs,
    ],
  );

  const handleCloseTab = useCallback(
    (closeId: string) => {
      const tab = tabs.find((item) => item.id === closeId);
      if ((isWorkspaceToolTabKind(tab, "files") || tab?.kind === "extension") && tab.tabDirty) {
        setPendingCloseTabId(closeId);
        return;
      }
      if (
        isWorkspaceToolTabKind(tab, "task") &&
        shouldConfirmTaskTabClose(getTaskTerminal(closeId))
      ) {
        setPendingTaskClose({ tabId: closeId, label: tab.tabTitle ?? "" });
        setTaskCloseDialogOpen(true);
        return;
      }
      performCloseTab(closeId);
    },
    [performCloseTab, tabs],
  );

  const handleConfirmCloseTab = useCallback(() => {
    if (!pendingCloseTabId) {
      return;
    }
    performCloseTab(pendingCloseTabId);
    setPendingCloseTabId(null);
  }, [pendingCloseTabId, performCloseTab]);

  const handleConfirmTaskCloseTab = useCallback(() => {
    if (!pendingTaskClose) {
      return;
    }
    const closeId = pendingTaskClose.tabId;
    // Keep pendingTaskClose latched: the closing dialog still renders its label
    // while the exit animation plays (same pattern as the sidebar delete dialog).
    setTaskCloseDialogOpen(false);
    void terminateTaskTerminalInstance(closeId);
    performCloseTab(closeId);
  }, [pendingTaskClose, performCloseTab]);

  const handleTabTitleChange = useCallback(
    (tabId: string, title: string | undefined) => {
      onTabsChange((prev) =>
        prev.map((item) =>
          item.kind === "built-in" && item.id === tabId && item.pinnedTitle !== true
            ? {
                ...item,
                tabTitle: title || undefined,
                tabDirty: title ? item.tabDirty : undefined,
                filesWorkspacePath: title ? item.filesWorkspacePath : undefined,
              }
            : item,
        ),
      );
    },
    [onTabsChange],
  );

  const handleTabDirtyChange = useCallback(
    (tabId: string, dirty: boolean) => {
      onTabsChange((prev) =>
        prev.map((item) => (item.id === tabId ? { ...item, tabDirty: dirty || undefined } : item)),
      );
    },
    [onTabsChange],
  );

  const handleTabFilesWorkspacePathChange = useCallback(
    (tabId: string, relativePath: string | undefined) => {
      onTabsChange((prev) =>
        prev.map((item) =>
          item.id === tabId ? { ...item, filesWorkspacePath: relativePath || undefined } : item,
        ),
      );
    },
    [onTabsChange],
  );

  const handleTabFilesPlanChange = useCallback((tabId: string, isPlan: boolean) => {
    setPlanTabIds((prev) => {
      if (prev.has(tabId) === isPlan) {
        return prev;
      }
      const updated = new Set(prev);
      if (isPlan) {
        updated.add(tabId);
      } else {
        updated.delete(tabId);
      }
      return updated;
    });
  }, []);

  const handleTabFilesViewModeChange = useCallback(
    (tabId: string, viewMode: "edit" | "preview") => {
      onTabsChange((prev) =>
        prev.map((item) =>
          isWorkspaceToolTabKind(item, "files") && item.id === tabId
            ? { ...item, filesViewMode: viewMode }
            : item,
        ),
      );
    },
    [onTabsChange],
  );

  // While full screen, the pinned conversation chrome (new thread, and on Win/Linux the sidebar
  // toggle) floats over the tab row's left edge; grow the margin to clear it. Margin (not
  // padding) so the tab bar's border box and -webkit-app-region: drag do not cover the pins. Keyed
  // on fullScreen (not chromePinned) so the inset retracts during the exit flight — the strict
  // reverse — while the pins themselves hold until the flight settles. The margin-left
  // transition lives in styles.css. Sidebar open on macOS windowed: the pinned cluster floats
  // over the sidebar, not the panel, so no extra inset. Empty session omits the new-thread
  // button, so the plus slot is not reserved.
  const isRtl = useIsRtl();
  const plusSlot = !threadSidebarOpen && hasNewThreadChrome;
  const toolTabsMarginInlineStart = !workspaceToolsFullScreen
    ? undefined
    : pinSidebarToggleOnDarwin
      ? threadSidebarOpen && !compactViewport
        ? undefined
        : isRtl
          ? plusSlot
            ? "calc(var(--spirit-macos-rtl-sidebar-toggle-inset-right) + 7.75rem)"
            : "calc(var(--spirit-macos-rtl-sidebar-toggle-inset-right) + 5.75rem)"
          : plusSlot
            ? "calc(var(--spirit-macos-traffic-lights-inset-left) + 8rem)"
            : "calc(var(--spirit-macos-traffic-lights-inset-left) + 6rem)"
      : plusSlot
        ? "8.375rem"
        : "6.375rem";

  return (
    <>
      <div
        ref={toolTabsBarRef}
        data-spirit-surface="workspace-tool-tabs"
        className="flex h-8 shrink-0 items-center gap-1 px-1"
        style={
          toolTabsMarginInlineStart ? { marginInlineStart: toolTabsMarginInlineStart } : undefined
        }
      >
        <ScrollArea
          scrollbars="horizontal"
          overscroll="contain"
          type="hover"
          scrollHideDelay={450}
          className="min-h-0 flex-1 self-stretch"
        >
          <RovingFocusGroup
            asChild
            orientation="horizontal"
            loop
            defaultCurrentTabStopId={activeTabId}
          >
            <div
              role="tablist"
              aria-label={t("workspace.toolTabs")}
              className="flex items-center gap-1"
            >
              {tabs.map((item) => {
                if (item.kind === "mcp-app") {
                  if (!isWorkspaceToolTabVisibleInContext(item, { workspaceRoot, sessionKey })) {
                    return null;
                  }
                  return (
                    <WorkspaceToolTabChip
                      key={item.id}
                      tab={item}
                      icon={Plug}
                      label={item.tabTitle}
                      selected={item.id === activeTabId}
                      onSelect={onActiveTabIdChange}
                      onClose={handleCloseTab}
                    />
                  );
                }
                if (item.kind === "extension") {
                  if (!isWorkspaceToolTabVisibleInContext(item, { workspaceRoot, sessionKey })) {
                    return null;
                  }
                  const entry = extensionContributions.find(
                    (candidate) =>
                      candidate.extension.id === item.extensionId &&
                      candidate.contribution.id === item.contributionId,
                  );
                  if (!entry) {
                    return null;
                  }
                  const icon = item.icon ?? entry.contribution.icon;
                  return (
                    <WorkspaceToolTabChip
                      key={item.id}
                      tab={item}
                      icon={Globe}
                      iconNode={
                        <ExtensionTabIcon
                          extensionId={item.extensionId}
                          icon={icon}
                          className="size-3.5 opacity-80"
                        />
                      }
                      label={extensionTabDisplayName(entry.contribution)}
                      selected={item.id === activeTabId}
                      onSelect={onActiveTabIdChange}
                      onClose={handleCloseTab}
                    />
                  );
                }
                const meta = TAB_KIND_META[item.builtInKind];
                const displayTitle = item.tabTitle;
                const filesTabIcon = isWorkspaceToolTabKind(item, "files")
                  ? resolveWorkspaceFilesTabIcon(displayTitle, { isPlan: planTabIds.has(item.id) })
                  : undefined;
                const Icon = filesTabIcon ?? meta.icon;
                return (
                  <WorkspaceToolTabChip
                    key={item.id}
                    tab={item}
                    icon={Icon}
                    label={workspaceToolTabLabel(item.builtInKind, tabs, item.id, t)}
                    selected={item.id === activeTabId}
                    onSelect={onActiveTabIdChange}
                    onClose={handleCloseTab}
                  />
                );
              })}
            </div>
          </RovingFocusGroup>
        </ScrollArea>
        <Tooltip delayDuration={300} disableHoverableContent>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              data-workspace-tools-fullscreen-toggle=""
              aria-label={
                workspaceToolsFullScreen
                  ? t("workspace.exitFullScreen")
                  : t("workspace.enterFullScreen")
              }
              aria-pressed={workspaceToolsFullScreen}
              onClick={toggleFullScreen}
              className={cn(
                "size-7 shrink-0 p-0 text-muted-foreground shadow-none hover:bg-canvas-hover hover:text-chrome-emphasis",
                instantHoverMotionClass,
              )}
            >
              {workspaceToolsFullScreen ? (
                <Minimize2 className="size-3.5" aria-hidden strokeWidth={1.75} />
              ) : (
                <Maximize2 className="size-3.5" aria-hidden strokeWidth={1.75} />
              )}
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom" sideOffset={4}>
            {workspaceToolsFullScreen
              ? t("workspace.exitFullScreen")
              : t("workspace.enterFullScreen")}{" "}
            <WorkspaceToolsFullScreenShortcutKbd />
          </TooltipContent>
        </Tooltip>
        <DropdownMenu modal open={addToolTabMenuOpen} onOpenChange={setAddToolTabMenuOpen}>
          <Tooltip delayDuration={300} disableHoverableContent>
            <TooltipTrigger asChild>
              <DropdownMenuTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  data-workspace-new-tool-tab=""
                  aria-label={t("workspace.newToolTab")}
                  className={cn(
                    "size-7 shrink-0 p-0 text-muted-foreground shadow-none hover:bg-canvas-hover hover:text-chrome-emphasis",
                    "aria-expanded:bg-canvas-hover aria-expanded:text-chrome-emphasis aria-expanded:hover:bg-canvas-hover",
                    instantHoverMotionClass,
                  )}
                >
                  <Plus className="size-3.5" aria-hidden strokeWidth={1.75} />
                </Button>
              </DropdownMenuTrigger>
            </TooltipTrigger>
            <TooltipContent side="bottom" sideOffset={4}>
              {t("common.new")} <NewToolTabShortcutKbd />
            </TooltipContent>
          </Tooltip>
          <DropdownMenuContent
            align="start"
            side="top"
            sideOffset={10}
            onCloseAutoFocus={(event) => {
              event.preventDefault();
            }}
            className={cn(
              "flex w-max min-w-[11rem] max-w-[min(15rem,calc(100vw-1.25rem))] flex-col",
              DESKTOP_OVERLAY_LIST_DROPDOWN_SURFACE,
              DESKTOP_OVERLAY_LIST_LIST_PADDING,
              DESKTOP_OVERLAY_LIST_LIST_GAP,
            )}
          >
            {(["files", "terminal", "git"] as const).map((kind) => {
              const meta = TAB_KIND_META[kind];
              const Icon = meta.icon;
              const terminalDisabled = kind === "terminal" && !canEmbedTerminal;
              const item = (
                <DropdownMenuItem
                  disabled={terminalDisabled}
                  className={cn(
                    "flex w-full cursor-pointer select-none items-center gap-2 rounded-sm text-start outline-none",
                    DESKTOP_OVERLAY_LIST_ITEM,
                    "text-popover-foreground",
                  )}
                  onSelect={() => {
                    if (terminalDisabled) {
                      return;
                    }
                    handleAddTab(kind);
                  }}
                >
                  <Icon className="size-4 shrink-0" aria-hidden strokeWidth={1.75} />
                  <span className="min-w-0 flex-1 truncate">{t(meta.labelKey)}</span>
                </DropdownMenuItem>
              );
              if (terminalDisabled) {
                return (
                  <Tooltip key={kind} delayDuration={300} disableHoverableContent>
                    <TooltipTrigger asChild>
                      <span className="flex w-full min-w-0">{item}</span>
                    </TooltipTrigger>
                    <TooltipContent side={isRtl ? "right" : "left"} sideOffset={6}>
                      {t("workspace.terminalDesktopOnly")}
                    </TooltipContent>
                  </Tooltip>
                );
              }
              return (
                <span key={kind} className="flex w-full min-w-0">
                  {item}
                </span>
              );
            })}
            {extensionContributions.map((entry) => (
              <DropdownMenuItem
                key={`${entry.extension.id}:${entry.contribution.id}`}
                data-workspace-extension-tab={`${entry.extension.id}:${entry.contribution.id}`}
                className={cn(
                  "flex w-full cursor-pointer select-none items-center gap-2 rounded-sm text-start outline-none",
                  DESKTOP_OVERLAY_LIST_ITEM,
                  "text-popover-foreground",
                )}
                onSelect={() => {
                  handleOpenExtensionContribution(entry);
                }}
              >
                <ExtensionTabIcon
                  extensionId={entry.extension.id}
                  icon={entry.contribution.icon}
                  className="size-4"
                />
                <span className="min-w-0 flex-1 truncate">
                  {extensionTabDisplayName(entry.contribution)}
                </span>
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden text-xs">
        {tabs.map((item) => {
          if (item.kind === "mcp-app") {
            const selected =
              item.id === activeTabId &&
              isWorkspaceToolTabVisibleInContext(item, { workspaceRoot, sessionKey });
            return (
              <div
                key={item.id}
                id={`workspace-tool-panel-${item.id}`}
                role="tabpanel"
                aria-labelledby={`workspace-tool-tab-${item.id}`}
                data-spirit-mcp-app-tab-panel={item.appKey}
                inert={!selected}
                aria-hidden={!selected}
                className={cn(
                  "absolute inset-0 flex min-h-0 flex-col overflow-hidden bg-background",
                  !selected && "pointer-events-none invisible",
                )}
              >
                <McpAppWorkspaceTabHost instanceKey={item.instanceKey} appKey={item.appKey} />
              </div>
            );
          }
          if (item.kind === "extension") {
            const entry = extensionContributions.find(
              (candidate) =>
                candidate.extension.id === item.extensionId &&
                candidate.contribution.id === item.contributionId,
            );
            if (!entry) {
              return null;
            }
            const selected =
              item.id === activeTabId &&
              isWorkspaceToolTabVisibleInContext(item, { workspaceRoot, sessionKey });
            return (
              <div
                key={item.id}
                id={`workspace-tool-panel-${item.id}`}
                role="tabpanel"
                aria-labelledby={`workspace-tool-tab-${item.id}`}
                // Unselected extension tabs stay laid out (invisible, not display:none) so their
                // native web views keep a real viewport for background automation.
                inert={!selected}
                aria-hidden={!selected}
                className={cn(
                  "absolute inset-0 flex min-h-0 flex-col overflow-hidden",
                  !selected && "invisible",
                )}
              >
                <ExtensionTabHost
                  tab={item}
                  contribution={entry.contribution}
                  active={selected}
                  useTranslucency={useTranslucency}
                  workspaceRoot={workspaceRoot}
                  gitSnapshot={gitSnapshot}
                  authorizationConfigured={
                    entry.extension.authorizations?.find(
                      (item) => item.id === entry.contribution.authorization,
                    )?.configured
                  }
                  sessionKey={sessionKey}
                  onRequest={onExtensionTabRequest}
                  allowComposerAttachments={entry.extension.requestedCapabilities?.includes(
                    "composer-attachments",
                  )}
                  onAttachment={(input) => {
                    if (input.kind === "prDiff" && onPrDiffAddToThread)
                      onPrDiffAddToThread(input.attachment);
                    else if (input.kind === "fileSnippet" && onFileSnippetAddToThread)
                      onFileSnippetAddToThread(input.attachment);
                    else if (input.kind === "terminalSnippet" && onTerminalAddToThread)
                      onTerminalAddToThread(input.attachment);
                    else if (input.kind === "browserElement" && onBrowserElementPicked)
                      onBrowserElementPicked(input.attachment);
                    else throw new Error("Composer attachment insertion is unavailable.");
                  }}
                  onChrome={onExtensionTabChrome}
                  subscribeEvents={subscribeExtensionTabEvents}
                  onWebView={onExtensionWebView}
                  subscribeWebViewEvents={subscribeExtensionWebViewEvents}
                />
              </div>
            );
          }
          const selected = item.id === activeTabId;
          const planRevealEnabled =
            isWorkspaceToolTabKind(item, "files") &&
            planRevealTabId != null &&
            item.id === planRevealTabId;
          const fileRevealEnabled =
            isWorkspaceToolTabKind(item, "files") &&
            fileRevealTabId != null &&
            item.id === fileRevealTabId;
          const restoredFileRevealEnabled =
            isWorkspaceToolTabKind(item, "files") &&
            !fileRevealEnabled &&
            Boolean(item.filesWorkspacePath);

          return (
            <div
              key={item.id}
              id={`workspace-tool-panel-${item.id}`}
              role="tabpanel"
              aria-labelledby={`workspace-tool-tab-${item.id}`}
              hidden={!selected}
              inert={!selected}
              aria-hidden={!selected}
              className={cn(
                "absolute inset-0 flex min-h-0 flex-col overflow-hidden p-0",
                !selected && "invisible",
              )}
            >
              {isWorkspaceToolTabKind(item, "files") ? (
                <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden pt-0">
                  <Suspense fallback={null}>
                    <WorkspaceFilesTab
                      workspaceRoot={workspaceRoot}
                      plan={plan}
                      listExplorerChildren={listExplorerChildren}
                      gitRevision={gitSnapshot?.revision}
                      workspaceContentInvalidation={workspaceContentInvalidation}
                      readWorkspaceTextFile={readWorkspaceTextFile}
                      writeWorkspaceTextFile={writeWorkspaceTextFile}
                      readHostTextFile={readHostTextFile}
                      writeHostTextFile={writeHostTextFile}
                      readManagedImagePreviewDataUrl={readManagedImagePreviewDataUrl}
                      readLocalImagePreviewDataUrl={readLocalImagePreviewDataUrl}
                      readLocalVideoPreviewUrl={readLocalVideoPreviewUrl}
                      onStartImplementing={onStartImplementing}
                      startImplementingDisabled={startImplementingDisabled}
                      autoRevealPlanNonce={planRevealEnabled ? autoRevealPlanNonce : 0}
                      planRevealEnabled={planRevealEnabled}
                      autoRevealFileNonce={
                        fileRevealEnabled ? autoRevealFileNonce : restoredFileRevealEnabled ? 1 : 0
                      }
                      fileRevealEnabled={fileRevealEnabled || restoredFileRevealEnabled}
                      fileRevealPath={fileRevealEnabled ? fileRevealPath : item.filesWorkspacePath}
                      fileRevealAbsolutePath={fileRevealAbsolutePath}
                      fileRevealScope={fileRevealScope}
                      fileRevealViewMode={
                        fileRevealEnabled ? fileRevealViewMode : item.filesViewMode
                      }
                      fileRevealDirectoryOnly={fileRevealDirectoryOnly}
                      fileRevealLine={fileRevealEnabled ? fileRevealLine : null}
                      fileRevealColumn={fileRevealEnabled ? fileRevealColumn : null}
                      searchWorkspaceContent={searchWorkspaceContent}
                      onTitleChange={(title) => handleTabTitleChange(item.id, title)}
                      onDirtyChange={(dirty) => handleTabDirtyChange(item.id, dirty)}
                      onOpenWorkspaceFile={onOpenWorkspaceFile}
                      onOpenWorkspaceFileInNewTab={onOpenWorkspaceFileInNewTab}
                      onFilesWorkspacePathChange={(path) =>
                        handleTabFilesWorkspacePathChange(item.id, path)
                      }
                      onFilesPlanChange={(isPlan) => handleTabFilesPlanChange(item.id, isPlan)}
                      onFilesViewModeChange={(viewMode) =>
                        handleTabFilesViewModeChange(item.id, viewMode)
                      }
                      onFileSnippetAddToThread={
                        onFileSnippetAddToThread
                          ? (attachment) =>
                              onFileSnippetAddToThread({ ...attachment, sourceTabId: item.id })
                          : undefined
                      }
                      onWorkspaceFileAddToThread={
                        onWorkspaceFileAddToThread
                          ? (relativePath) => onWorkspaceFileAddToThread(relativePath, item.id)
                          : undefined
                      }
                      useTranslucency={useTranslucency}
                      codeCompletionEnabled={codeCompletionEnabled}
                    />
                  </Suspense>
                </div>
              ) : isWorkspaceToolTabKind(item, "terminal") ? (
                mountedTerminalTabIds.has(item.id) ? (
                  <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
                    <Suspense fallback={null}>
                      <WorkspaceTerminalTab
                        workspaceRoot={workspaceRoot}
                        useTranslucency={useTranslucency}
                        onTitleChange={(title) => handleTabTitleChange(item.id, title)}
                        terminalDisplayName={workspaceTerminalChipDisplayName(item, tabs, t)}
                        onTerminalAddToThread={
                          onTerminalAddToThread
                            ? (attachment) =>
                                onTerminalAddToThread({ ...attachment, sourceTabId: item.id })
                            : undefined
                        }
                        suspendTerminalResize={isResizing}
                      />
                    </Suspense>
                  </div>
                ) : null
              ) : isWorkspaceToolTabKind(item, "task") ? (
                mountedTerminalTabIds.has(item.id) ? (
                  <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
                    <Suspense fallback={null}>
                      <WorkspaceTaskTerminalTab
                        tabId={item.id}
                        taskKey={item.taskKey ?? ""}
                        useTranslucency={useTranslucency}
                        onTitleChange={(title) => handleTabTitleChange(item.id, title)}
                        suspendTerminalResize={isResizing}
                      />
                    </Suspense>
                  </div>
                ) : null
              ) : (
                <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
                  <Suspense fallback={null}>
                    <WorkspaceGitTab
                      gitSnapshot={gitSnapshot}
                      isActive={selected}
                      gitChipBusy={gitChipBusy}
                      readGitWorkingTree={readGitWorkingTree}
                      readGitHistory={readGitHistory}
                      readGitCommitMessage={readGitCommitMessage}
                      submitGitChip={submitGitChip}
                      onGitCommitAddToThread={
                        onGitCommitAddToThread
                          ? (attachment) =>
                              onGitCommitAddToThread({ ...attachment, sourceTabId: item.id })
                          : undefined
                      }
                      onOpenChangedFile={onOpenWorkspaceFile}
                    />
                  </Suspense>
                </div>
              )}
            </div>
          );
        })}
        {visibleTabs.length === 0 ? (
          <div
            data-spirit-surface="workspace-tools-empty"
            className="flex min-h-0 w-full flex-1 items-center justify-center p-6"
          >
            <div
              role="group"
              aria-label={t("workspace.newToolTab")}
              className="flex w-full max-w-xs flex-col gap-1"
            >
              {(["files", "terminal", "git"] as const).map((kind) => {
                const meta = TAB_KIND_META[kind];
                const Icon = meta.icon;
                const terminalDisabled = kind === "terminal" && !canEmbedTerminal;
                const button = (
                  <Button
                    key={kind}
                    type="button"
                    variant="ghost"
                    disabled={terminalDisabled}
                    data-workspace-empty-open-tab={kind}
                    onClick={() => handleAddTab(kind)}
                    className="h-9 w-full justify-start gap-2.5 rounded-lg border-0 bg-transparent px-3 text-start text-sm font-normal text-foreground shadow-none !transition-none hover:bg-canvas-hover hover:text-foreground"
                  >
                    <Icon className="size-4 shrink-0" aria-hidden strokeWidth={1.75} />
                    <span className="min-w-0 flex-1 truncate">{t(meta.labelKey)}</span>
                  </Button>
                );
                if (terminalDisabled) {
                  return (
                    <Tooltip key={kind} delayDuration={300} disableHoverableContent>
                      <TooltipTrigger asChild>
                        <span className="flex w-full min-w-0">{button}</span>
                      </TooltipTrigger>
                      <TooltipContent side="bottom" sideOffset={4}>
                        {t("workspace.terminalDesktopOnly")}
                      </TooltipContent>
                    </Tooltip>
                  );
                }
                return button;
              })}
              {extensionContributions.map((entry) => (
                <Button
                  key={`${entry.extension.id}:${entry.contribution.id}`}
                  type="button"
                  variant="ghost"
                  data-workspace-empty-open-extension-tab={`${entry.extension.id}:${entry.contribution.id}`}
                  onClick={() => handleOpenExtensionContribution(entry)}
                  className="h-9 w-full justify-start gap-2.5 rounded-lg border-0 bg-transparent px-3 text-start text-sm font-normal text-foreground shadow-none !transition-none hover:bg-canvas-hover hover:text-foreground"
                >
                  <ExtensionTabIcon
                    extensionId={entry.extension.id}
                    icon={entry.contribution.icon}
                    className="size-4"
                  />
                  <span className="min-w-0 flex-1 truncate">
                    {extensionTabDisplayName(entry.contribution)}
                  </span>
                </Button>
              ))}
            </div>
          </div>
        ) : null}
        <WorkspaceToolsFloatingComposer
          visible={workspaceToolsFullScreen && visibleTabs.length > 0}
          useTranslucency={useTranslucency}
        />
      </div>

      <AlertDialog
        open={pendingCloseTabId !== null}
        onOpenChange={(open) => {
          if (!open) {
            setPendingCloseTabId(null);
          }
        }}
        title={t("workspace.unsavedChangesCloseConfirmTitle")}
        description={t("workspace.unsavedChangesCloseConfirmDescription")}
        confirmLabel={t("common.close")}
        cancelLabel={t("common.cancel")}
        onConfirm={() => {
          handleConfirmCloseTab();
        }}
      />
      <AlertDialog
        open={taskCloseDialogOpen}
        onOpenChange={(open) => {
          if (!open) {
            setTaskCloseDialogOpen(false);
          }
        }}
        title={t("task.terminateConfirmTitle")}
        description={t("task.terminateConfirmDescription", {
          label: pendingTaskClose?.label ?? "",
        })}
        confirmLabel={t("task.terminateConfirmAction")}
        cancelLabel={t("common.cancel")}
        onConfirm={() => {
          handleConfirmTaskCloseTab();
        }}
      />
    </>
  );
});

export const WorkspaceToolsDock = memo(WorkspaceToolsDockInner);
