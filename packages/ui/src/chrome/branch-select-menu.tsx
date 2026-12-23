import { GitBranch } from "@spiritagent/icons/git-branch";
import { useMemo, useState } from "react";

import { DESKTOP_GHOST_MENU_TRIGGER, DESKTOP_OVERLAY_LIST_ITEM_SELECTED } from "../chrome.js";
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

const DESKTOP_MENU_TRIGGER_TEXT_CLASS = cn("text-xs", FONT_WEIGHT_NORMAL);

export type BranchSelectMenuLabels = {
  selectBranch: string;
  noBranch: string;
};

export type BranchSelectMenuProps = {
  branches: readonly string[];
  selectedBranch?: string;
  currentBranch?: string;
  labels: BranchSelectMenuLabels;
  loadingLabel?: string;
  disabled?: boolean;
  onBranchChange(branch: string): void;
};

function BranchSelectMenuItem({
  branch,
  activeBranch,
  index,
  keyboardHighlighted,
}: {
  branch: string;
  activeBranch?: string;
  index: number;
  keyboardHighlighted: boolean;
}) {
  const { ref: labelRef, isTruncated } = useTruncatedElement<HTMLSpanElement>(branch);

  return (
    <TooltipItem
      asChild
      keyboardHighlighted={keyboardHighlighted}
      item={isTruncated ? branch : null}
    >
      <VirtualSelectItem
        index={index}
        value={branch}
        label={branch}
        className={cn(
          "min-w-0",
          DESKTOP_MENU_TRIGGER_TEXT_CLASS,
          activeBranch === branch && DESKTOP_OVERLAY_LIST_ITEM_SELECTED,
        )}
      >
        <span ref={labelRef} className="min-w-0 truncate">
          {branch}
        </span>
      </VirtualSelectItem>
    </TooltipItem>
  );
}

export function BranchSelectMenu({
  branches,
  selectedBranch,
  currentBranch,
  labels,
  loadingLabel,
  disabled = false,
  onBranchChange,
}: BranchSelectMenuProps) {
  const isRtl = useDirection() === "rtl";
  const tooltipActions = useOptionalTooltipStableActions();
  const [menuOpen, setMenuOpen] = useState(false);
  const activeBranch = selectedBranch ?? currentBranch;
  const label = activeBranch ?? (loadingLabel ? labels.selectBranch : labels.noBranch);
  const triggerDisabled = disabled || (!loadingLabel && branches.length === 0);
  const suppressTooltip = menuOpen || triggerDisabled;
  const { ref: labelRef, isTruncated: isLabelTruncated } =
    useTruncatedElement<HTMLSpanElement>(label);
  const tooltipText = isLabelTruncated ? label : labels.selectBranch;

  const items = useMemo(() => branches.map((value) => ({ value, label: value })), [branches]);
  return (
    <VirtualSelect
      variant="branch"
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
      onOpenChange={(open) => {
        setMenuOpen(open);
        if (!open) {
          tooltipActions?.dismissIfOpen();
        }
      }}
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
      renderItem={({ value }, index, keyboardHighlighted) => (
        <BranchSelectMenuItem
          branch={value}
          activeBranch={activeBranch}
          index={index}
          keyboardHighlighted={keyboardHighlighted}
        />
      )}
      renderList={(rows) => (
        <Tooltip<string> getItemId={(branch) => branch} delayDuration={300} disableHoverableContent>
          <Tooltip.Zone>{rows}</Tooltip.Zone>
          <TooltipContent side={isRtl ? "left" : "right"} sideOffset={8}>
            {(activeItem) => (typeof activeItem === "string" ? activeItem : null)}
          </TooltipContent>
        </Tooltip>
      )}
    />
  );
}
