import { expect, test } from "vitest";

import { buildActionPaletteItems, isLocaleOptionAction } from "@/lib/action-palette";

test.each(["", "Arabic", " arabic ", "ar", "العربية"])(
  "the locale palette offers Arabic for %j",
  (query) => {
    const t = (key: string) => (key === "settings.langAr" ? "العربية" : key);
    const matches = buildActionPaletteItems(query, t, "locale").filter(isLocaleOptionAction);
    expect(matches.map((item) => item.value)).toContain("ar");
  },
);
