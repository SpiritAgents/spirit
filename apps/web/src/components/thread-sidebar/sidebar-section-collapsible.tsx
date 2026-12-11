import { ChevronRight } from "@spiritagent/icons/chevron-right";
import { Trash2 } from "lucide-react";
import type { ReactNode } from "react";

import {
  AnimatedCollapse,
  AnimatedCollapseContent,
  AnimatedCollapseTrigger,
} from "@spiritagent/ui/animated-collapse";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "@spiritagent/ui/context-menu";
import { cn } from "@spiritagent/ui/cn";

import { sidebarSectionChevronClass, sidebarSectionHeaderTriggerClass } from "./styles";

export type SidebarSectionContextMenuConfig = {
  ariaLabel: string;
  itemLabel: string;
  icon?: ReactNode;
  disabled?: boolean;
  disabledTitle?: string;
  onSelect(): void;
};

type SidebarSectionCollapsibleProps = {
  label: string;
  expanded: boolean;
  disabled?: boolean;
  headerClassName?: string;
  onOpenChange(open: boolean): void;
  contextMenu?: SidebarSectionContextMenuConfig;
  children: ReactNode;
};

export function SidebarSectionCollapsible({
  label,
  expanded,
  disabled,
  headerClassName,
  onOpenChange,
  contextMenu,
  children,
}: SidebarSectionCollapsibleProps) {
  const headerTrigger = (
    <AnimatedCollapseTrigger
      disabled={disabled}
      className={cn(sidebarSectionHeaderTriggerClass, headerClassName)}
    >
      <span className="inline-flex min-w-0 max-w-full items-center gap-1">
        <span className="truncate">{label}</span>
        <ChevronRight
          className={cn(sidebarSectionChevronClass, expanded && "rotate-90")}
          aria-hidden
          strokeWidth={1.75}
        />
      </span>
    </AnimatedCollapseTrigger>
  );

  return (
    <AnimatedCollapse
      open={expanded}
      onOpenChange={(open) => {
        if (disabled) {
          return;
        }
        onOpenChange(open);
      }}
      className="min-w-0"
    >
      {contextMenu ? (
        <ContextMenu>
          <ContextMenuTrigger asChild>{headerTrigger}</ContextMenuTrigger>
          <ContextMenuContent aria-label={contextMenu.ariaLabel}>
            <ContextMenuItem
              variant="destructive"
              disabled={contextMenu.disabled}
              title={contextMenu.disabled ? contextMenu.disabledTitle : undefined}
              onSelect={() => {
                contextMenu.onSelect();
              }}
            >
              {contextMenu.icon ?? <Trash2 aria-hidden strokeWidth={1.75} />}
              {contextMenu.itemLabel}
            </ContextMenuItem>
          </ContextMenuContent>
        </ContextMenu>
      ) : (
        headerTrigger
      )}
      <AnimatedCollapseContent className="min-w-0">{children}</AnimatedCollapseContent>
    </AnimatedCollapse>
  );
}
