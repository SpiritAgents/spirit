import { expect, test } from "vitest";

import { formatRelativeTime } from "./format-relative-time.js";

test("relative times follow locale, style and reference time changes between rows", () => {
  const timestamp = "2026-01-01T00:00:00Z";
  const nowMs = Date.parse(timestamp) + 180_000;
  for (const [locale, style] of [
    ["en-US", "long"],
    ["en-US", "narrow"],
    ["fr", "narrow"],
    ["en-US", "narrow"],
    ["en-US", "long"],
  ] as const) {
    const expected = new Intl.RelativeTimeFormat(locale, { numeric: "auto", style });
    expect(formatRelativeTime(timestamp, locale, { nowMs, style })).toBe(
      expected.format(-3, "minute"),
    );
    expect(formatRelativeTime(timestamp, locale, { nowMs: nowMs + 60_000, style })).toBe(
      expected.format(-4, "minute"),
    );
  }
});

test("an invalid locale uses the English fallback without affecting Chinese spacing", () => {
  const timestamp = "2026-01-01T00:00:00Z";
  const options = { nowMs: Date.parse(timestamp) + 180_000 };
  const chinese = () => formatRelativeTime(timestamp, "zh-Hans-CN", options);
  expect(chinese()).toMatch(/^3 /);
  expect(formatRelativeTime(timestamp, "zh-!", options)).toBe(
    formatRelativeTime(timestamp, "en-US", options),
  );
  expect(chinese()).toMatch(/^3 /);
});
