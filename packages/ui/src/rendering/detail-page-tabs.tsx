import { useId, useRef, useState, type ReactNode, type RefObject } from "react";

import { PR_SUBTAB_SHELL_DIVIDER_ATTR } from "./workspace-tools-panel-edge.js";
import { useWorkspaceToolsShellHorizontalDivider } from "./use-workspace-tools-shell-horizontal-divider.js";
import { cn } from "../cn.js";
import { RovingFocusGroup, RovingFocusItem } from "../roving-focus-group.js";

export type DetailPageTabItem<T extends string> = {
  id: T;
  label: string;
};

export type DetailPageTabsProps<T extends string> = {
  tabs: readonly DetailPageTabItem<T>[];
  activeTab: T;
  onTabChange: (tab: T) => void;
  ariaLabel: string;
  size?: "default" | "compact";
  children: ReactNode;
  className?: string;
  contentClassName?: string;
  /** Extra classes on the tab list row (e.g. symmetric vertical padding). */
  tabListClassName?: string;
  /** Draw tab divider on workspace tools shell (spans resize column + panel). */
  edgeToPanelDivider?: boolean;
  /** Shell divider data attribute; defaults to PR sub-tab attr. */
  shellDividerAttr?: string;
  /** Re-sync shell divider when sibling layout changes (e.g. resizable overview pane). */
  shellDividerWatchRefs?: RefObject<HTMLElement | null>[];
  shellDividerLayoutDeps?: readonly unknown[];
};

const tabListClassBySize = {
  default: "gap-1 pt-0.5",
  compact: "gap-3 pt-0.5",
} as const;

const tabButtonClassBySize = {
  default: "rounded-md px-3 py-2 text-sm underline-offset-[10px]",
  compact: "rounded-sm px-0 py-1 text-xs underline-offset-[6px]",
} as const;

const containerClassBySize = {
  default: "flex flex-col gap-4",
  compact: "flex flex-col gap-0",
} as const;

export function DetailPageTabs<T extends string>({
  tabs,
  activeTab,
  onTabChange,
  ariaLabel,
  size = "default",
  children,
  className,
  contentClassName,
  tabListClassName,
  edgeToPanelDivider = false,
  shellDividerAttr = PR_SUBTAB_SHELL_DIVIDER_ATTR,
  shellDividerWatchRefs,
  shellDividerLayoutDeps = [],
}: DetailPageTabsProps<T>) {
  const idPrefix = useId();
  const tabIdFor = (id: T) => `${idPrefix}-tab-${id}`;
  const tabPanelId = `${idPrefix}-tabpanel-${activeTab}`;
  const tabBarRef = useRef<HTMLDivElement>(null);
  const [focusedTabState, setFocusedTabState] = useState<{
    syncedActiveTab: T;
    tabStopId: T;
  }>({ syncedActiveTab: activeTab, tabStopId: activeTab });

  const currentTabStopId =
    focusedTabState.syncedActiveTab === activeTab ? focusedTabState.tabStopId : activeTab;

  const handleCurrentTabStopIdChange = (tabStopId: string | null) => {
    if (tabStopId === null) {
      return;
    }
    setFocusedTabState({ syncedActiveTab: activeTab, tabStopId: tabStopId as T });
  };

  useWorkspaceToolsShellHorizontalDivider(
    tabBarRef,
    {
      enabled: edgeToPanelDivider,
      edge: "bottom",
      dividerAttr: shellDividerAttr,
      watchRefs: shellDividerWatchRefs,
    },
    [activeTab, ...shellDividerLayoutDeps],
  );

  return (
    <div className={cn(containerClassBySize[size], className)}>
      <div
        ref={tabBarRef}
        className={cn("shrink-0 w-full", !edgeToPanelDivider && "border-b border-border/40")}
      >
        <RovingFocusGroup
          asChild
          orientation="horizontal"
          loop
          currentTabStopId={currentTabStopId}
          onCurrentTabStopIdChange={handleCurrentTabStopIdChange}
        >
          <div
            className={cn("flex flex-wrap px-3 pb-3", tabListClassBySize[size], tabListClassName)}
            role="tablist"
            aria-label={ariaLabel}
          >
            {tabs.map(({ id, label }) => {
              const selected = activeTab === id;
              const tabId = tabIdFor(id);

              return (
                <RovingFocusItem asChild key={id} tabStopId={id} active={selected}>
                  <button
                    id={tabId}
                    type="button"
                    role="tab"
                    aria-selected={selected}
                    aria-controls={selected ? tabPanelId : undefined}
                    className={cn(
                      "outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
                      tabButtonClassBySize[size],
                      selected
                        ? "font-normal text-foreground underline decoration-foreground/80"
                        : "text-muted-foreground hover:bg-canvas-hover hover:text-chrome-emphasis",
                    )}
                    onClick={() => onTabChange(id)}
                  >
                    {label}
                  </button>
                </RovingFocusItem>
              );
            })}
          </div>
        </RovingFocusGroup>
      </div>
      <div
        id={tabPanelId}
        role="tabpanel"
        aria-labelledby={tabIdFor(activeTab)}
        className={contentClassName}
      >
        {children}
      </div>
    </div>
  );
}
