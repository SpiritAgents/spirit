import { X } from "@spiritagent/icons/x";

import { useTranslation } from "react-i18next";

import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "@spiritagent/ui/context-menu";
import { Toggle } from "@spiritagent/ui/toggle";
import { RovingFocusItem } from "@spiritagent/ui/roving-focus-group";
import type { DesktopMarketplaceSource } from "@spiritagent/api/types";

type MarketplaceSourceTabProps = {
  source: DesktopMarketplaceSource;
  active: boolean;
  onSelect: (sourceId: string) => void;
  onRemove: (source: DesktopMarketplaceSource) => void;
};

/** One marketplace source tab; custom sources carry a right-click remove menu. */
export function MarketplaceSourceTab({
  source,
  active,
  onSelect,
  onRemove,
}: MarketplaceSourceTabProps) {
  const { t } = useTranslation();
  const label =
    source.id === "built-in"
      ? t("marketplace.tabBuiltIn")
      : source.id === "personal"
        ? t("marketplace.tabPersonal")
        : source.displayName;

  const tab = (
    <RovingFocusItem asChild tabStopId={source.id} active={active}>
      <Toggle
        size="sm"
        pressed={active}
        onPressedChange={() => onSelect(source.id)}
        role="tab"
        aria-selected={active}
        aria-pressed={undefined}
        aria-label={label}
      >
        {label}
      </Toggle>
    </RovingFocusItem>
  );
  if (source.internal) {
    return <span className="contents">{tab}</span>;
  }
  return (
    <ContextMenu>
      {/* No asChild onto the Toggle: the trigger's own data-state="closed"
          would reach Toggle.Root through the Slot merge, and radix Toggle
          spreads incoming props after its own data-state, so the menu state
          would clobber data-state="on" and silently disable all
          data-[state=on] styling on the tab. */}
      <ContextMenuTrigger className="inline-flex">{tab}</ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuItem variant="destructive" onSelect={() => onRemove(source)}>
          <X aria-hidden strokeWidth={1.75} />
          {t("marketplace.removeMarketplace")}
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}
