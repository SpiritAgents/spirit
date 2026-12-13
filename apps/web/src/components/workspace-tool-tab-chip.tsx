import { X } from "@spiritagent/icons/x";
import type { ElementType, ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { toggleVariants } from "@spiritagent/ui/toggle";
import { RovingFocusAction, RovingFocusItem } from "@spiritagent/ui/roving-focus-group";
import { cn } from "@spiritagent/ui/cn";
import type { WorkspaceToolTab } from "@/lib/workspace-tool-tabs";

type WorkspaceToolTabChipProps = {
  tab: WorkspaceToolTab;
  icon: ElementType;
  iconNode?: ReactNode;
  label: string;
  selected: boolean;
  onSelect: (tabId: string) => void;
  onClose: (tabId: string) => void;
};

/** One Toggle surface around separate tab selection and close buttons. */
export function WorkspaceToolTabChip({
  tab,
  icon: Icon,
  iconNode,
  label,
  selected,
  onSelect,
  onClose,
}: WorkspaceToolTabChipProps) {
  const { t } = useTranslation();
  const displayTitle = tab.tabTitle?.trim() || label;

  return (
    <div
      data-slot="workspace-tool-tab-chip"
      data-state={selected ? "on" : "off"}
      className={cn(
        toggleVariants({ variant: "default", size: "sm" }),
        "group/tab relative max-w-[9rem] shrink-0 items-stretch rounded-lg p-0 text-xs text-muted-foreground",
      )}
      onMouseDown={(event) => {
        if (event.button === 1) {
          event.preventDefault();
        }
      }}
      onAuxClick={(event) => {
        if (event.button === 1) {
          event.preventDefault();
          event.stopPropagation();
          onClose(tab.id);
        }
      }}
    >
      <RovingFocusItem asChild tabStopId={tab.id} active={selected}>
        <button
          type="button"
          role="tab"
          id={`workspace-tool-tab-${tab.id}`}
          aria-selected={selected}
          aria-controls={`workspace-tool-panel-${tab.id}`}
          title={displayTitle}
          className="flex min-w-0 flex-1 items-center gap-1 rounded-lg bg-transparent px-2 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/50"
          onClick={() => onSelect(tab.id)}
        >
          {iconNode ?? (
            <Icon className="size-3.5 shrink-0 opacity-80" aria-hidden strokeWidth={1.75} />
          )}
          <span
            data-slot="workspace-tool-tab-title"
            className={cn(
              "flex min-w-0 flex-auto items-center gap-1.5 overflow-hidden group-hover/tab:workspace-tab-title-fade group-focus-within/tab:workspace-tab-title-fade",
              selected &&
                "[@media(hover:none)]:workspace-tab-title-fade pointer-coarse:workspace-tab-title-fade",
            )}
          >
            <span className="truncate">{displayTitle}</span>
            {tab.tabDirty ? (
              <span
                className="size-1.5 shrink-0 rounded-full bg-muted-foreground"
                role="status"
                aria-label={t("workspace.unsavedChangesIndicator")}
              />
            ) : null}
          </span>
        </button>
      </RovingFocusItem>
      <RovingFocusAction tabStopId={tab.id}>
        <button
          type="button"
          className={cn(
            "absolute right-1 top-1/2 flex size-5 -translate-y-1/2 items-center justify-center rounded-full bg-transparent p-0 opacity-0 outline-none pointer-events-none group-hover/tab:pointer-events-auto group-hover/tab:opacity-100 group-focus-within/tab:pointer-events-auto group-focus-within/tab:opacity-100 focus-visible:ring-2 focus-visible:ring-ring/50",
            selected &&
              "[@media(hover:none)]:pointer-events-auto [@media(hover:none)]:opacity-100 pointer-coarse:pointer-events-auto pointer-coarse:opacity-100",
          )}
          aria-label={t("workspace.closeTab", { label: displayTitle })}
          onClick={(event) => {
            event.stopPropagation();
            onClose(tab.id);
          }}
        >
          <X className="size-3 opacity-70" aria-hidden strokeWidth={1.75} />
        </button>
      </RovingFocusAction>
    </div>
  );
}
