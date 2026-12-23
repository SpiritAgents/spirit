import { expect, test } from "vitest";

import { buildActionPickerItems, isLocaleOptionAction } from "@/lib/action-picker";

test.each(["", "Arabic", " arabic ", "ar", "العربية"])(
  "the language picker offers Arabic for %j",
  (query) => {
    const t = (key: string) => (key === "settings.langAr" ? "العربية" : key);
    const matches = buildActionPickerItems(query, t, "locale").filter(isLocaleOptionAction);
    expect(matches.map((item) => item.value)).toContain("ar");
  },
);
