import { GitBranch } from "@spiritagent/icons/git-branch";
import { useMemo, useState } from "react";

import {
  DESKTOP_GHOST_MENU_TRIGGER,
  DESKTOP_OVERLAY_LIST_ITEM_SECONDARY,
  DESKTOP_OVERLAY_LIST_ITEM_SELECTED,
} from "../chrome.js";
import { cn } from "../cn.js";
import { useDirection } from "../direction.js";
import { useTruncatedElement } from "../hooks/use-truncated-element.js";
import { Tooltip, TooltipContent, TooltipItem, TooltipTrigger } from "../tooltip.js";
import { FONT_WEIGHT_NORMAL } from "../typography.js";
import { VirtualSelect, VirtualSelectItem, VirtualSelectTrigger } from "../virtual-select.js";

const DESKTOP_MENU_TRIGGER_TEXT_CLASS = cn("text-xs", FONT_WEIGHT_NORMAL);

export type BranchSelectMenuLabels = {
  selectBranch: string;
  noBranch: string;
  branchCheckedOutAt?(worktreePath: string): string;
};

export type BranchSelectMenuProps = {
  branches: readonly string[];
  occupiedBranches?: ReadonlyMap<string, string>;
  selectedBranch?: string;
  currentBranch?: string;
  labels: BranchSelectMenuLabels;
  loadingLabel?: string;
  disabled?: boolean;
  onBranchChange(branch: string): void;
};

function BranchSelectMenuItem({
  branch,
  detail,
  activeBranch,
  index,
  keyboardHighlighted,
}: {
  branch: string;
  detail?: string;
  activeBranch?: string;
  index: number;
  keyboardHighlighted: boolean;
}) {
  const { ref: labelRef, isTruncated } = useTruncatedElement<HTMLSpanElement>(branch);
  const { ref: detailRef, isTruncated: isDetailTruncated } =
    useTruncatedElement<HTMLSpanElement>(detail);
  const occupied = detail !== undefined;
  const tooltip = occupied ? `${branch}\n${detail}` : branch;

  return (
    <TooltipItem
      asChild
      keyboardHighlighted={keyboardHighlighted}
      item={isTruncated || isDetailTruncated ? tooltip : null}
    >
      <VirtualSelectItem
        index={index}
        value={branch}
        label={branch}
        disabled={occupied}
        className={cn(
          "min-w-0 items-start",
          // Disabled options still need hover events for the full worktree path.
          "data-disabled:pointer-events-auto data-disabled:cursor-default data-disabled:text-muted-foreground data-disabled:opacity-100",
          DESKTOP_MENU_TRIGGER_TEXT_CLASS,
          activeBranch === branch && DESKTOP_OVERLAY_LIST_ITEM_SELECTED,
        )}
      >
        <GitBranch
          className="mt-px size-3.5 shrink-0 text-muted-foreground/80"
          aria-hidden
          strokeWidth={1.75}
        />
        <span className="min-w-0 flex-1">
          <span ref={labelRef} className="block truncate leading-4">
            {branch}
          </span>
          {occupied && (
            <span
              ref={detailRef}
              className={cn(DESKTOP_OVERLAY_LIST_ITEM_SECONDARY, "block leading-4")}
            >
              {detail}
            </span>
          )}
        </span>
      </VirtualSelectItem>
    </TooltipItem>
  );
}

export function BranchSelectMenu({
  branches,
  occupiedBranches,
  selectedBranch,
  currentBranch,
  labels,
  loadingLabel,
  disabled = false,
  onBranchChange,
}: BranchSelectMenuProps) {
  const isRtl = useDirection() === "rtl";
  const [menuOpen, setMenuOpen] = useState(false);
  const activeBranch = selectedBranch ?? currentBranch;
  const label = activeBranch ?? (loadingLabel ? labels.selectBranch : labels.noBranch);
  const triggerDisabled = disabled || (!loadingLabel && branches.length === 0);
  const suppressTooltip = menuOpen || triggerDisabled;
  const { ref: labelRef, isTruncated: isLabelTruncated } =
    useTruncatedElement<HTMLSpanElement>(label);
  const tooltipText = isLabelTruncated ? label : labels.selectBranch;

  const items = useMemo(
    () =>
      branches.map((value) => {
        const detail = occupiedBranches?.get(value);
        return { value, label: value, detail, disabled: detail !== undefined };
      }),
    [branches, occupiedBranches],
  );
  return (
    <VirtualSelect
      variant="branch"
      contentClassName={
        occupiedBranches?.size ? "w-[min(22rem,calc(100vw-1.25rem))] max-w-none" : undefined
      }
      open={menuOpen}
      items={items}
      empty={
        loadingLabel && (
          <p className="px-2 py-4 text-center text-xs text-muted-foreground" role="status">
            {loadingLabel}
          </p>
        )
      }
      value={activeBranch ?? null}
      onValueChange={onBranchChange}
      onOpenChange={setMenuOpen}
      trigger={
        <Tooltip
          open={suppressTooltip ? false : undefined}
          delayDuration={300}
          disableHoverableContent
        >
          <TooltipTrigger asChild>
            <VirtualSelectTrigger
              disabled={triggerDisabled}
              render={
                <button
                  type="button"
                  aria-label={labels.selectBranch}
                  disabled={triggerDisabled}
                  className={cn(
                    DESKTOP_GHOST_MENU_TRIGGER,
                    "max-w-[min(12rem,28vw)]",
                    DESKTOP_MENU_TRIGGER_TEXT_CLASS,
                    "text-muted-foreground",
                  )}
                >
                  <GitBranch
                    className="size-3.5 shrink-0 text-muted-foreground/80"
                    aria-hidden
                    strokeWidth={1.75}
                  />
                  <span ref={labelRef} className="min-w-0 flex-1 truncate">
                    {label}
                  </span>
                </button>
              }
            />
          </TooltipTrigger>
          <TooltipContent side="top" sideOffset={4}>
            {tooltipText}
          </TooltipContent>
        </Tooltip>
      }
      renderItem={({ value, detail: worktreePath }, index, keyboardHighlighted) => (
        <BranchSelectMenuItem
          branch={value}
          detail={
            worktreePath === undefined
              ? undefined
              : (labels.branchCheckedOutAt?.(worktreePath) ?? worktreePath)
          }
          activeBranch={activeBranch}
          index={index}
          keyboardHighlighted={keyboardHighlighted}
        />
      )}
      renderList={(rows) => (
        <Tooltip<string> getItemId={(text) => text} delayDuration={300} disableHoverableContent>
          <Tooltip.Zone>{rows}</Tooltip.Zone>
          <TooltipContent
            side={isRtl ? "left" : "right"}
            sideOffset={8}
            className="rounded-lg whitespace-pre-wrap wrap-anywhere"
          >
            {(activeItem) => (typeof activeItem === "string" ? activeItem : null)}
          </TooltipContent>
        </Tooltip>
      )}
    />
  );
}
