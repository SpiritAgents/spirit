import { describe, expect, test } from "vitest";
import type { DesktopMarketplaceCatalogEntry } from "@spiritagent/api/types";

import {
  joinMarketplaceSectionNames,
  MARKETPLACE_SECTION_NAMED_LIMIT,
  MARKETPLACE_SECTION_VISIBLE_LIMIT,
  truncateMarketplaceSection,
} from "@/lib/marketplace-section-truncation";

describe("marketplace section truncation and locale separators", () => {
  test("joinMarketplaceSectionNames uses Arabic comma for ar locales, CJK comma for zh/ja, and ASCII comma otherwise", () => {
    const names = ["Alpha", "Beta", "Gamma"];
    expect(joinMarketplaceSectionNames(names, "ar")).toBe("Alpha، Beta، Gamma");
    expect(joinMarketplaceSectionNames(names, "ar-SA")).toBe("Alpha، Beta، Gamma");
    expect(joinMarketplaceSectionNames(names, "ar_EG")).toBe("Alpha، Beta، Gamma");
    expect(joinMarketplaceSectionNames(names, "zh-Hans-CN")).toBe("Alpha、Beta、Gamma");
    expect(joinMarketplaceSectionNames(names, "ja")).toBe("Alpha、Beta、Gamma");
    expect(joinMarketplaceSectionNames(names, "en-US")).toBe("Alpha, Beta, Gamma");
    expect(joinMarketplaceSectionNames(names, "fr")).toBe("Alpha, Beta, Gamma");
    // Unrelated 3-letter primary subtag beginning with "ar" must not be treated as Arabic.
    expect(joinMarketplaceSectionNames(names, "arn")).toBe("Alpha, Beta, Gamma");
  });

  test("truncateMarketplaceSection partitions visible, hidden, named, and restCount", () => {
    const total = MARKETPLACE_SECTION_VISIBLE_LIMIT + MARKETPLACE_SECTION_NAMED_LIMIT + 2;
    const entries = Array.from({ length: total }, (_, index) => ({
      id: `ext-${index}`,
      displayName: `Ext ${index}`,
    })) as DesktopMarketplaceCatalogEntry[];

    const result = truncateMarketplaceSection(entries);
    expect(result.visible).toHaveLength(MARKETPLACE_SECTION_VISIBLE_LIMIT);
    expect(result.hidden).toHaveLength(MARKETPLACE_SECTION_NAMED_LIMIT + 2);
    expect(result.named).toHaveLength(MARKETPLACE_SECTION_NAMED_LIMIT);
    expect(result.restCount).toBe(2);
  });
});
