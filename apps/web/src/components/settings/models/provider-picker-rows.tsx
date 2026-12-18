import { RovingFocusItem } from "@spiritagent/ui/roving-focus-group";
import { ProviderIcon } from "@/components/settings/models/provider-icon";
import { DESKTOP_INSET_SURFACE } from "@/lib/desktop-chrome";
import { contributionSelectionKey } from "@/lib/provider-model-profiles";
import { cn } from "@spiritagent/ui/cn";
import type { ProviderContributionSummaryDto } from "@spiritagent/api/types";

export type ProviderPickerRow = {
  /** Stable selection key (`<extensionId>::<providerId>`). */
  id: string;
  extensionId: string;
  providerId: string;
  label: string;
  featured?: boolean;
  iconDataUrl?: string;
  iconMonochrome?: boolean;
  contribution: ProviderContributionSummaryDto;
};

export function providerRowsFromCatalog(
  catalog: readonly ProviderContributionSummaryDto[],
  locale?: string,
): ProviderPickerRow[] {
  return catalog
    .map((contribution) => ({
      id: contributionSelectionKey(contribution),
      extensionId: contribution.extensionId,
      providerId: contribution.providerId,
      label: contribution.displayName,
      ...(contribution.featured ? { featured: true } : {}),
      ...(contribution.iconDataUrl ? { iconDataUrl: contribution.iconDataUrl } : {}),
      iconMonochrome: contribution.iconMonochrome,
      contribution,
    }))
    .sort((left, right) => left.label.localeCompare(right.label, locale));
}

export function filterProviderRows(
  rows: readonly ProviderPickerRow[],
  query: string,
): ProviderPickerRow[] {
  const normalized = query.trim().toLowerCase();
  if (!normalized) {
    return [...rows];
  }
  return rows.filter(
    (row) =>
      row.label.toLowerCase().includes(normalized) ||
      row.providerId.toLowerCase().includes(normalized),
  );
}

export function ProviderPickerRowButton({
  row,
  onSelect,
}: {
  row: ProviderPickerRow;
  onSelect: (contribution: ProviderContributionSummaryDto) => void;
}) {
  return (
    <RovingFocusItem asChild tabStopId={row.id}>
      <button
        type="button"
        className={cn(
          DESKTOP_INSET_SURFACE,
          "flex w-full items-center gap-2.5 rounded-md px-3 py-[11px] text-start text-sm outline-none",
          "hover:before:bg-overlay-hover",
          "focus-visible:ring-0 focus-visible:before:ring-2 focus-visible:before:ring-inset focus-visible:before:ring-ring/50",
        )}
        onClick={() => onSelect(row.contribution)}
      >
        <ProviderIcon
          iconDataUrl={row.iconDataUrl}
          monochrome={row.iconMonochrome}
          className="size-4 text-foreground"
        />
        <span className="min-w-0 flex-1 truncate">{row.label}</span>
      </button>
    </RovingFocusItem>
  );
}
