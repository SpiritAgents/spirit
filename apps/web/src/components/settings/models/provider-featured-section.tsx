import type { ComponentProps, KeyboardEventHandler, ReactNode, Ref } from "react";
import { RovingFocusGroup } from "@spiritagent/ui/roving-focus-group";
import { StickyScrollArea } from "@spiritagent/ui/rendering/sticky-scroll-area";
import { bottomScrollFadeMaskStyle } from "@/lib/mask-styles";
import {
  ProviderPickerRowButton,
  type ProviderPickerRow,
} from "@/components/settings/models/provider-picker-rows";
import type { ProviderContributionSummaryDto } from "@spiritagent/api/types";

type ProviderFeaturedSectionProps = {
  label: string;
  rows: readonly ProviderPickerRow[];
  children: ReactNode;
  onSelect: (contribution: ProviderContributionSummaryDto) => void;
  className?: string;
  listClassName?: string;
  listRef?: Ref<HTMLDivElement>;
  onListKeyDownCapture?: KeyboardEventHandler<HTMLDivElement>;
  type?: ComponentProps<typeof StickyScrollArea>["type"];
  hideScrollbar?: boolean;
  hasMoreBelow?: boolean;
  animateFade?: boolean;
  onScrollRootChange?: (root: HTMLDivElement | null) => void;
};

export function ProviderFeaturedSection({
  label,
  rows,
  children,
  onSelect,
  className,
  listClassName,
  listRef,
  onListKeyDownCapture,
  type = "auto",
  hideScrollbar = false,
  hasMoreBelow = false,
  animateFade = true,
  onScrollRootChange,
}: ProviderFeaturedSectionProps) {
  const hasFeatured = rows.length > 0;
  const sections = hasFeatured
    ? [
        {
          label,
          rows: rows.map((row) => (
            <ProviderPickerRowButton key={row.id} row={row} onSelect={onSelect} />
          )),
        },
      ]
    : [];

  return (
    <StickyScrollArea
      ref={onScrollRootChange}
      data-spirit-surface="provider-featured-scroll"
      sections={sections}
      headerClassName="px-3"
      headingLevel={2}
      type={type}
      overscroll="contain"
      className={className}
      viewportClassName={hideScrollbar ? "no-scrollbar" : undefined}
      style={bottomScrollFadeMaskStyle(hasMoreBelow, { animate: animateFade })}
    >
      {(featured) => (
        <RovingFocusGroup asChild orientation="vertical" onKeyDownCapture={onListKeyDownCapture}>
          <div ref={listRef} className={listClassName}>
            {hasFeatured && <div className="mb-3">{featured}</div>}
            {children}
          </div>
        </RovingFocusGroup>
      )}
    </StickyScrollArea>
  );
}
