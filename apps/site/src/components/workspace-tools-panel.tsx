import type { SpiritIconComponent } from "@spiritagent/icons";
import { Globe } from "@spiritagent/icons/globe";
import { resizeCursor, useDragResizeCursor } from "@spiritagent/ui/resize-cursor";
import {
  useCallback,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useDirection } from "@spiritagent/ui/direction";
import { FONT_WEIGHT_NORMAL } from "@/lib/typography";

import { GitBranch } from "@spiritagent/icons/git-branch";
import { FileText, Terminal } from "lucide-react";
import dynamic from "next/dynamic";

import { protectBrandTokens } from "@/components/no-translate";
import { useI18n } from "@/i18n/provider";
import type { DesignModeDemoState } from "@/lib/design-mode-demo-state";
import {
  WORKSPACE_TOOLS_DEFAULT_VIEWPORT_WIDTH_PX,
  WORKSPACE_TOOLS_MIN_WIDTH_PX,
  computeWorkspaceToolsMaxWidthPx,
  writeWorkspaceToolsWidthPx,
} from "@/lib/layout-prefs";
import {
  desktopTranslucencyTintClass,
  desktopTranslucencyWorkspaceTabSelectedClass,
} from "@/lib/desktop-translucency-surface";
import { instantHoverMotionClass } from "@/lib/desktop-chrome";
import {
  createInitialWorkspaceToolsState,
  DESIGN_MODE_BROWSER_URL,
  type WorkspaceToolTab,
  type WorkspaceToolTabKind,
} from "@/lib/workspace-tool-tabs";
import { cn } from "@spiritagent/ui/cn";
import type { WorkspaceExplorerListResult } from "@/types/spirit-desktop";

const WorkspaceBrowserPreviewTab = dynamic(
  () =>
    import("@/components/workspace-browser-preview-tab").then(
      (mod) => mod.WorkspaceBrowserPreviewTab,
    ),
  { ssr: false },
);

const WorkspaceFilesPanel = dynamic(
  () => import("@/components/workspace-files-panel").then((mod) => mod.WorkspaceFilesPanel),
  { ssr: false },
);

const WorkspaceGitPreviewTab = dynamic(
  () => import("@/components/workspace-git-preview-tab").then((mod) => mod.WorkspaceGitPreviewTab),
  { ssr: false },
);

const WorkspaceTerminalTab = dynamic(
  () => import("@/components/workspace-terminal-tab").then((mod) => mod.WorkspaceTerminalTab),
  { ssr: false },
);

export type WorkspaceToolsTab = "files" | "terminal" | "git";

export type WorkspaceToolsDockProps = {
  panelId?: string;
  workspaceRoot: string;
  branch?: string;
  listExplorerChildren: (relativePath: string) => Promise<WorkspaceExplorerListResult>;
  widthPx: number;
  minWidthPx?: number;
  maxWidthPx?: number;
  onWidthPxChange(next: number): void;
  open: boolean;
  className?: string;
  baseToneClassName?: string;
  useTranslucency?: boolean;
  dockMode?: "legacy" | "designMode";
  designModeState?: DesignModeDemoState;
  onDesignModeStateChange?: (patch: Partial<DesignModeDemoState>) => void;
  onDesignModeUserInteract?: () => void;
};

const LEGACY_TAB_ITEMS: Array<{
  id: WorkspaceToolsTab;
  labelKey: "filesTab" | "terminalTab" | "gitTab";
  icon: typeof FileText | SpiritIconComponent;
}> = [
  { id: "files", labelKey: "filesTab", icon: FileText },
  { id: "terminal", labelKey: "terminalTab", icon: Terminal },
  { id: "git", labelKey: "gitTab", icon: GitBranch },
];

const DESIGN_TAB_META: Record<
  WorkspaceToolTabKind,
  {
    labelKey: "filesTab" | "terminalTab" | "gitTab" | "browserTab";
    icon: typeof FileText | SpiritIconComponent;
  }
> = {
  files: { labelKey: "filesTab", icon: FileText },
  terminal: { labelKey: "terminalTab", icon: Terminal },
  git: { labelKey: "gitTab", icon: GitBranch },
  browser: { labelKey: "browserTab", icon: Globe },
};

function subscribeWindowResize(onStoreChange: () => void): () => void {
  window.addEventListener("resize", onStoreChange);
  return () => window.removeEventListener("resize", onStoreChange);
}

function noopSubscribe(): () => void {
  return () => {};
}

function getServerWorkspaceToolsMaxWidthPx(): number {
  return computeWorkspaceToolsMaxWidthPx(WORKSPACE_TOOLS_DEFAULT_VIEWPORT_WIDTH_PX);
}

export function WorkspaceToolsDock({
  panelId,
  workspaceRoot,
  branch,
  listExplorerChildren,
  widthPx,
  minWidthPx = WORKSPACE_TOOLS_MIN_WIDTH_PX,
  maxWidthPx: maxWidthPxProp,
  onWidthPxChange,
  open,
  className,
  baseToneClassName,
  useTranslucency = false,
  dockMode = "legacy",
  designModeState,
  onDesignModeStateChange,
  onDesignModeUserInteract,
}: WorkspaceToolsDockProps) {
  const { messages } = useI18n();
  const fallbackPanelId = useId();
  const resolvedPanelId = panelId ?? fallbackPanelId;
  const toolsCopy = messages.desktop.tools;
  const [legacyTab, setLegacyTab] = useState<WorkspaceToolsTab>("files");
  const [designTabsState] = useState(() => {
    const initial = createInitialWorkspaceToolsState(true);
    const browserTab = initial.tabs.find((tab) => tab.kind === "browser");
    const tabs = initial.tabs.map((tab) =>
      tab.kind === "browser"
        ? { ...tab, tabTitle: messages.common.brand, browserUrl: DESIGN_MODE_BROWSER_URL }
        : tab,
    );
    return {
      tabs,
      activeTabId: browserTab?.id ?? initial.activeTabId,
    };
  });
  const [activeDesignTabId, setActiveDesignTabId] = useState(designTabsState.activeTabId);
  const [hasOpened, setHasOpened] = useState(open);
  if (open && !hasOpened) {
    setHasOpened(true);
  }
  const [isResizing, setIsResizing] = useState(false);
  const isRtl = useDirection() === "rtl";
  const resizeEdge = isRtl ? "right" : "left";
  const dragRef = useRef<{ startX: number; startWidth: number } | null>(null);
  const dragCursor = useDragResizeCursor();
  const latestWidthPxRef = useRef(widthPx);
  useLayoutEffect(() => {
    latestWidthPxRef.current = widthPx;
  }, [widthPx]);
  const shouldTrackViewportWidth = maxWidthPxProp === undefined;
  const viewportMaxWidthPx = useSyncExternalStore(
    shouldTrackViewportWidth ? subscribeWindowResize : noopSubscribe,
    computeWorkspaceToolsMaxWidthPx,
    getServerWorkspaceToolsMaxWidthPx,
  );
  const maxWidthPx = maxWidthPxProp ?? viewportMaxWidthPx;
  const dockWidthPx = open ? widthPx + 4 : 0;

  const activeDesignTab = useMemo(
    () => designTabsState.tabs.find((tab) => tab.id === activeDesignTabId),
    [activeDesignTabId, designTabsState.tabs],
  );

  if (!open && isResizing) {
    setIsResizing(false);
  }

  const clampWidth = useCallback(
    (value: number) => Math.min(maxWidthPx, Math.max(minWidthPx, value)),
    [maxWidthPx, minWidthPx],
  );

  const onResizePointerDown = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      event.preventDefault();
      setIsResizing(true);
      dragRef.current = { startX: event.clientX, startWidth: widthPx };
      dragCursor.start(resizeCursor(widthPx, WORKSPACE_TOOLS_MIN_WIDTH_PX, maxWidthPx, resizeEdge));
      event.currentTarget.setPointerCapture(event.pointerId);
    },
    [dragCursor, maxWidthPx, resizeEdge, widthPx],
  );

  const onResizePointerMove = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      const drag = dragRef.current;
      if (!drag) {
        return;
      }
      const delta = isRtl ? event.clientX - drag.startX : drag.startX - event.clientX;
      const next = clampWidth(drag.startWidth + delta);
      dragCursor.update(resizeCursor(next, WORKSPACE_TOOLS_MIN_WIDTH_PX, maxWidthPx, resizeEdge));
      onWidthPxChange(next);
    },
    [clampWidth, dragCursor, isRtl, maxWidthPx, onWidthPxChange, resizeEdge],
  );

  const endResize = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      dragCursor.end();
      setIsResizing(false);
      if (dragRef.current) {
        writeWorkspaceToolsWidthPx(latestWidthPxRef.current);
      }
      dragRef.current = null;
      try {
        event.currentTarget.releasePointerCapture(event.pointerId);
      } catch {
        // Pointer capture may already be released.
      }
    },
    [dragCursor],
  );

  const renderLegacyTabPanel = () => {
    if (legacyTab === "files") {
      return (
        <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden px-2 pb-2 pt-2">
          <WorkspaceFilesPanel
            workspaceRoot={workspaceRoot}
            listExplorerChildren={listExplorerChildren}
          />
        </div>
      );
    }
    if (legacyTab === "terminal") {
      return (
        <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden px-2 pb-2 pt-2">
          <WorkspaceTerminalTab workspaceRoot={workspaceRoot} />
        </div>
      );
    }
    return (
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden px-2 pb-2 pt-2">
        <WorkspaceGitPreviewTab branch={branch} />
      </div>
    );
  };

  const renderDesignTabPanel = (tab: WorkspaceToolTab) => {
    if (tab.kind === "browser" && designModeState) {
      return (
        <WorkspaceBrowserPreviewTab
          designModeState={designModeState}
          onDesignModeStateChange={onDesignModeStateChange}
          onDesignModeUserInteract={onDesignModeUserInteract}
          useTranslucency={useTranslucency}
        />
      );
    }
    if (tab.kind === "files") {
      return (
        <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden px-2 pb-2 pt-2">
          <WorkspaceFilesPanel
            workspaceRoot={workspaceRoot}
            listExplorerChildren={listExplorerChildren}
          />
        </div>
      );
    }
    if (tab.kind === "terminal") {
      return (
        <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden px-2 pb-2 pt-2">
          <WorkspaceTerminalTab workspaceRoot={workspaceRoot} />
        </div>
      );
    }
    return (
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden px-2 pb-2 pt-2">
        <WorkspaceGitPreviewTab branch={branch} />
      </div>
    );
  };

  return (
    <div
      className={cn(
        "flex h-full min-h-0 shrink-0 flex-row self-stretch overflow-hidden",
        isResizing
          ? "transition-none"
          : "transition-[width] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none motion-reduce:duration-0",
        !open && "pointer-events-none select-none",
        className,
      )}
      style={{ width: dockWidthPx }}
      aria-hidden={!open}
      inert={!open}
    >
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label={toolsCopy.resizeAria}
        className={cn(
          "group relative z-10 w-1 shrink-0 touch-none select-none",
          "before:absolute before:inset-y-0 before:-start-1 before:w-3 before:content-['']",
        )}
        style={{
          cursor: resizeCursor(widthPx, WORKSPACE_TOOLS_MIN_WIDTH_PX, maxWidthPx, resizeEdge),
        }}
        onPointerDown={onResizePointerDown}
        onPointerMove={onResizePointerMove}
        onPointerUp={endResize}
        onPointerCancel={endResize}
      >
        <div
          className={cn(
            "pointer-events-none absolute inset-y-0 start-0 w-px transition-colors",
            useTranslucency
              ? "bg-black/5 group-hover:bg-black/10 dark:bg-white/10 dark:group-hover:bg-white/14"
              : "bg-border/40 group-hover:bg-border/55",
          )}
          aria-hidden
        />
      </div>

      <div
        role="region"
        id={resolvedPanelId}
        className={cn(
          "flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden text-foreground",
          useTranslucency
            ? desktopTranslucencyTintClass(useTranslucency)
            : (baseToneClassName ?? "bg-background"),
        )}
        aria-label={toolsCopy.panelAria}
      >
        {dockMode === "designMode" ? (
          <div className="flex shrink-0 items-end gap-0 border-b border-border/40 pt-1.5 pb-0 px-1">
            <div
              role="tablist"
              aria-label={toolsCopy.tabListAria}
              className="flex min-w-0 flex-1 items-end gap-0 overflow-x-auto"
            >
              {designTabsState.tabs.map((item) => {
                const meta = DESIGN_TAB_META[item.kind];
                const Icon = meta.icon;
                const selected = item.id === activeDesignTabId;
                const displayTitle = item.tabTitle;
                return (
                  <div
                    key={item.id}
                    className={cn(
                      "group/tab relative flex shrink-0 items-stretch rounded-t-md border border-transparent",
                      displayTitle ? "max-w-[9rem]" : "max-w-[3rem]",
                      selected
                        ? cn(
                            "border-border/40 text-foreground shadow-sm",
                            desktopTranslucencyWorkspaceTabSelectedClass(useTranslucency),
                          )
                        : "text-muted-foreground hover:bg-accent hover:text-accent-foreground",
                    )}
                  >
                    <button
                      type="button"
                      role="tab"
                      aria-selected={selected}
                      tabIndex={selected ? 0 : -1}
                      title={displayTitle ?? toolsCopy[meta.labelKey]}
                      className={`flex min-w-0 flex-1 items-center gap-1 rounded-t-md bg-transparent py-2 px-2 text-xs ${FONT_WEIGHT_NORMAL} outline-none`}
                      onClick={() => setActiveDesignTabId(item.id)}
                    >
                      <Icon
                        className="size-3.5 shrink-0 opacity-80"
                        aria-hidden
                        strokeWidth={1.75}
                      />
                      {displayTitle ? (
                        <span className="truncate">{protectBrandTokens(displayTitle)}</span>
                      ) : null}
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        ) : (
          <div
            role="tablist"
            aria-label={toolsCopy.tabListAria}
            className="flex shrink-0 gap-0 border-b border-border/40 px-1 pt-1.5 pb-0"
          >
            {LEGACY_TAB_ITEMS.map((item) => {
              const Icon = item.icon;
              const selected = legacyTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  tabIndex={selected ? 0 : -1}
                  className={cn(
                    `flex min-w-0 flex-auto items-center justify-center gap-1.5 rounded-t-md border border-transparent px-2 py-2 text-xs ${FONT_WEIGHT_NORMAL} transition-colors`,
                    "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/50",
                    instantHoverMotionClass,
                    selected
                      ? cn(
                          "border-border/40 text-foreground shadow-sm",
                          desktopTranslucencyWorkspaceTabSelectedClass(useTranslucency),
                        )
                      : "text-muted-foreground hover:bg-foreground/[0.04] hover:text-foreground dark:hover:bg-foreground/10",
                  )}
                  onClick={() => setLegacyTab(item.id)}
                >
                  <Icon className="size-3.5 shrink-0 opacity-80" aria-hidden strokeWidth={1.75} />
                  <span className="truncate">{toolsCopy[item.labelKey]}</span>
                </button>
              );
            })}
          </div>
        )}

        <div
          role="tabpanel"
          className={cn(
            "flex min-h-0 flex-1 flex-col overflow-hidden text-xs",
            dockMode === "legacy" &&
              (legacyTab === "files" || legacyTab === "terminal"
                ? "p-0"
                : "p-3 text-muted-foreground"),
          )}
          aria-live="polite"
        >
          {hasOpened
            ? dockMode === "designMode" && activeDesignTab
              ? renderDesignTabPanel(activeDesignTab)
              : renderLegacyTabPanel()
            : null}
        </div>
      </div>
    </div>
  );
}
