import type { DesktopMarketplaceCatalogEntry } from "@spiritagent/api/types";

export const MARKETPLACE_SECTION_VISIBLE_LIMIT = 6;

export const MARKETPLACE_SECTION_NAMED_LIMIT = 3;

export interface MarketplaceSectionTruncation {
  visible: DesktopMarketplaceCatalogEntry[];
  hidden: DesktopMarketplaceCatalogEntry[];
  /**
   * The hidden rows the entry names and stacks icons for — the same items in
   * the same order, so the stacked icons always match the label.
   */
  named: DesktopMarketplaceCatalogEntry[];
  restCount: number;
}

// The see-more label and icon stack use the same leading subset of hidden rows.
export function truncateMarketplaceSection(
  items: readonly DesktopMarketplaceCatalogEntry[],
): MarketplaceSectionTruncation {
  const visible = items.slice(0, MARKETPLACE_SECTION_VISIBLE_LIMIT);
  const hidden = items.slice(MARKETPLACE_SECTION_VISIBLE_LIMIT);
  const named = hidden.slice(0, MARKETPLACE_SECTION_NAMED_LIMIT);
  return { visible, hidden, named, restCount: hidden.length - named.length };
}

/**
 * Join the see-more entry's extension names. CJK enumeration uses "、", Arabic
 * uses "، ", and other locales use ", ". Intl.ListFormat is not used: its
 * unit/conjunction styles are inconsistent across the app's locales (zh-Hans-CN
 * unit joins with no separator at all; de/fr/es unit-long inject a conjunction
 * that would duplicate the label template's own "and").
 */
export function joinMarketplaceSectionNames(names: readonly string[], language: string): string {
  const primary = language.trim().replace(/_/g, "-").toLowerCase().split("-")[0];
  let separator = ", ";
  if (primary === "zh" || primary === "ja") {
    separator = "、";
  } else if (primary === "ar") {
    separator = "، ";
  }
  return names.join(separator);
}
