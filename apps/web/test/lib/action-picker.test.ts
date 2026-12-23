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

test("actions match every word of the query in any order", () => {
  const ids = (query: string) => buildActionPickerItems(query, (key) => key).map(({ id }) => id);
  expect(ids("thread new")).toContain("action:new-thread");
  expect(ids("thread unrelated")).toEqual([]);
});
