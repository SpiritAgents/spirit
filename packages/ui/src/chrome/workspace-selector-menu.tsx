import { useMemo, useState } from "react";
import { FolderPlus, MessageCircle } from "lucide-react";

import {
  DESKTOP_GHOST_MENU_TRIGGER,
  DESKTOP_OVERLAY_LIST_ITEM,
  DESKTOP_OVERLAY_LIST_ITEM_PRIMARY,
  DESKTOP_OVERLAY_LIST_ITEM_SELECTED,
} from "../chrome.js";
import { cn } from "../cn.js";
import { useDirection } from "../direction.js";
import { VirtualSelect, VirtualSelectItem, VirtualSelectTrigger } from "../virtual-select.js";
import { useTruncatedElement } from "../hooks/use-truncated-element.js";
import {
  Tooltip,
  TooltipContent,
  TooltipItem,
  TooltipTrigger,
  useOptionalTooltipStableActions,
} from "../tooltip.js";
import { FONT_WEIGHT_NORMAL } from "../typography.js";
import {
  resolveWorkspaceSelectorLabel,
  sameWorkspacePath,
  type WorkspaceBindingKind,
  type WorkspaceDisplayOption,
} from "./workspace-display-label.js";

const NO_WORKSPACE = "action:no-workspace";
const DESKTOP_MENU_TRIGGER_TEXT_CLASS = cn("text-xs", FONT_WEIGHT_NORMAL);

export type WorkspaceSelectorLabels = {
  selectWorkspace: string;
  searchWorkspace: string;
  addWorkspace: string;
  noWorkspace: string;
  noMatches: string;
  currentWorkspace: string;
};

export type WorkspaceSelectorMenuProps = {
  currentWorkspaceRoot: string;
  workspaceBinding: WorkspaceBindingKind;
  availableWorkspaces: readonly WorkspaceDisplayOption[];
  labels: WorkspaceSelectorLabels;
  disabled?: boolean;
  onSelectWorkspace(workspaceRoot: string): void;
  onSelectNoWorkspace?(): void;
  onAddWorkspace?(): void;
  showNoWorkspaceOption?: boolean;
  triggerClassName?: string;
};

type WorkspaceListTooltipItem = {
  id: string;
  label: string;
};

function WorkspaceSelectorMenuItem({
  workspace,
  selected,
  index,
  keyboardHighlighted,
}: {
  workspace: WorkspaceDisplayOption;
  selected: boolean;
  index: number;
  keyboardHighlighted: boolean;
}) {
  const { ref: labelRef, isTruncated: isLabelTruncated } = useTruncatedElement<HTMLSpanElement>(
    workspace.label,
  );
  const tooltipItem: WorkspaceListTooltipItem | null = isLabelTruncated
    ? {
        id: workspace.path,
        label: workspace.label,
      }
    : null;

  return (
    <TooltipItem asChild item={tooltipItem} keyboardHighlighted={keyboardHighlighted}>
      <VirtualSelectItem
        index={index}
        value={workspace.path}
        label={workspace.label}
        className={cn(
          "min-w-0",
          DESKTOP_MENU_TRIGGER_TEXT_CLASS,
          DESKTOP_OVERLAY_LIST_ITEM,
          selected && DESKTOP_OVERLAY_LIST_ITEM_SELECTED,
        )}
      >
        <span
          ref={labelRef}
          className={cn(DESKTOP_OVERLAY_LIST_ITEM_PRIMARY, "min-w-0 flex-1 truncate")}
        >
          {workspace.label}
        </span>
      </VirtualSelectItem>
    </TooltipItem>
  );
}

export function WorkspaceSelectorMenu({
  currentWorkspaceRoot,
  workspaceBinding,
  availableWorkspaces,
  labels,
  disabled,
  onSelectWorkspace,
  onSelectNoWorkspace,
  onAddWorkspace,
  showNoWorkspaceOption = true,
  triggerClassName,
}: WorkspaceSelectorMenuProps) {
  const isRtl = useDirection() === "rtl";
  const tooltipActions = useOptionalTooltipStableActions();
  const [menuOpen, setMenuOpen] = useState(false);
  const [workspaceFilter, setWorkspaceFilter] = useState("");
  const filteredWorkspaces = useMemo(() => {
    const query = workspaceFilter.trim().toLowerCase();
    if (!query) {
      return availableWorkspaces;
    }
    return availableWorkspaces.filter(
      (workspace) =>
        workspace.label.toLowerCase().includes(query) ||
        workspace.path.toLowerCase().includes(query),
    );
  }, [availableWorkspaces, workspaceFilter]);
  const items = useMemo(
    () =>
      filteredWorkspaces.map((workspace) => ({
        workspace,
        value: workspace.path,
        label: workspace.label,
      })),
    [filteredWorkspaces],
  );
  const currentWorkspaceLabel = useMemo(
    () =>
      resolveWorkspaceSelectorLabel(
        currentWorkspaceRoot,
        workspaceBinding,
        availableWorkspaces,
        (key) => (key === "app.noWorkspace" ? labels.noWorkspace : labels.currentWorkspace),
      ),
    [
      availableWorkspaces,
      currentWorkspaceRoot,
      labels.currentWorkspace,
      labels.noWorkspace,
      workspaceBinding,
    ],
  );
  const suppressTooltip = menuOpen || disabled === true;
  const { ref: triggerLabelRef, isTruncated: isTriggerLabelTruncated } =
    useTruncatedElement<HTMLSpanElement>(currentWorkspaceLabel);
  const triggerTooltipText = isTriggerLabelTruncated
    ? currentWorkspaceLabel
    : labels.selectWorkspace;
  const footerItems = useMemo(() => {
    const actions = [];
    if (onAddWorkspace) {
      actions.push({
        value: "action:add-workspace",
        label: labels.addWorkspace,
        icon: <FolderPlus className="size-3 shrink-0" aria-hidden strokeWidth={1.75} />,
        onSelect: onAddWorkspace,
      });
    }
    if (showNoWorkspaceOption && onSelectNoWorkspace) {
      actions.push({
        value: NO_WORKSPACE,
        label: labels.noWorkspace,
        icon: <MessageCircle className="size-3 shrink-0" aria-hidden strokeWidth={1.75} />,
        onSelect: onSelectNoWorkspace,
      });
    }
    return actions;
  }, [
    labels.addWorkspace,
    labels.noWorkspace,
    onAddWorkspace,
    onSelectNoWorkspace,
    showNoWorkspaceOption,
  ]);

  return (
    <VirtualSelect
      variant="workspace"
      items={items}
      value={
        workspaceBinding === "project"
          ? (items.find((item) => sameWorkspacePath(item.value, currentWorkspaceRoot))?.value ??
            null)
          : showNoWorkspaceOption && onSelectNoWorkspace
            ? NO_WORKSPACE
            : null
      }
      onValueChange={onSelectWorkspace}
      open={menuOpen}
      query={workspaceFilter}
      onQueryChange={setWorkspaceFilter}
      placeholder={labels.searchWorkspace}
      onOpenChange={(open) => {
        setMenuOpen(open);
        if (!open) tooltipActions?.dismissIfOpen();
      }}
      trigger={
        <Tooltip
          open={suppressTooltip ? false : undefined}
          delayDuration={300}
          disableHoverableContent
        >
          <TooltipTrigger asChild>
            <VirtualSelectTrigger
              disabled={disabled}
              render={
                <button
                  type="button"
                  disabled={disabled}
                  aria-label={labels.selectWorkspace}
                  className={cn(
                    DESKTOP_GHOST_MENU_TRIGGER,
                    DESKTOP_MENU_TRIGGER_TEXT_CLASS,
                    "text-muted-foreground",
                    triggerClassName,
                  )}
                >
                  <span ref={triggerLabelRef} className="min-w-0 truncate">
                    {currentWorkspaceLabel}
                  </span>
                </button>
              }
            />
          </TooltipTrigger>
          <TooltipContent side="top" sideOffset={4}>
            {triggerTooltipText}
          </TooltipContent>
        </Tooltip>
      }
      footerItems={footerItems}
      empty={
        <p className="px-2 py-4 text-center text-xs text-muted-foreground">{labels.noMatches}</p>
      }
      renderItem={({ workspace }, index, keyboardHighlighted) => (
        <WorkspaceSelectorMenuItem
          workspace={workspace}
          selected={
            workspaceBinding === "project" &&
            sameWorkspacePath(workspace.path, currentWorkspaceRoot)
          }
          index={index}
          keyboardHighlighted={keyboardHighlighted}
        />
      )}
      renderList={(rows) => (
        <Tooltip<WorkspaceListTooltipItem>
          getItemId={(item) => item.id}
          delayDuration={300}
          disableHoverableContent
        >
          <Tooltip.Zone>{rows}</Tooltip.Zone>
          <TooltipContent side={isRtl ? "left" : "right"} sideOffset={8}>
            {(activeItem) => {
              if (!activeItem || typeof activeItem !== "object") {
                return null;
              }
              const item = activeItem as WorkspaceListTooltipItem;
              return <span className="block min-w-0 max-w-full break-words">{item.label}</span>;
            }}
          </TooltipContent>
        </Tooltip>
      )}
    />
  );
}
