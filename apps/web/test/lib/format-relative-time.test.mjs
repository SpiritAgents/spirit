import assert from "node:assert/strict";
import { test } from "vitest";

import { formatRelativeTime } from "../../src/lib/format-relative-time.ts";

function withMockedNow(nowUnixMs, run) {
  const originalNow = Date.now;
  Date.now = () => nowUnixMs;
  try {
    run();
  } finally {
    Date.now = originalNow;
  }
}

test("formatRelativeTime inserts spaces between digits and Chinese units for zh locales", () => {
  withMockedNow(Date.parse("2026-06-28T12:00:00.000Z"), () => {
    const threeMinutesAgo = "2026-06-28T11:57:00.000Z";
    assert.equal(formatRelativeTime(threeMinutesAgo, "zh-Hans-CN"), "3 分钟前");
    assert.equal(formatRelativeTime(threeMinutesAgo, "zh-Hans"), "3 分钟前");
  });
});

test("formatRelativeTime leaves Chinese auto labels without numeric units unchanged", () => {
  withMockedNow(Date.parse("2026-06-28T12:00:00.000Z"), () => {
    const yesterday = "2026-06-27T12:00:00.000Z";
    assert.equal(formatRelativeTime(yesterday, "zh-Hans-CN"), "昨天");
  });
});

test("formatRelativeTime follows the UI locale instead of English fallback", () => {
  withMockedNow(Date.parse("2026-06-28T12:00:00.000Z"), () => {
    const threeMinutesAgo = "2026-06-28T11:57:00.000Z";
    const yesterday = "2026-06-27T12:00:00.000Z";
    assert.equal(formatRelativeTime(threeMinutesAgo, "ja"), "3 分前");
    assert.equal(formatRelativeTime(yesterday, "ja"), "昨日");
    assert.equal(formatRelativeTime(threeMinutesAgo, "de"), "vor 3 Minuten");
    assert.equal(formatRelativeTime(yesterday, "de"), "gestern");
  });
});

test("formatRelativeTime returns justNowLabel for timestamps under one minute", () => {
  const nowMs = Date.parse("2026-06-28T12:00:00.000Z");
  assert.equal(
    formatRelativeTime("2026-06-28T11:59:15.000Z", "zh-Hans-CN", {
      justNowLabel: "刚刚",
      nowMs,
    }),
    "刚刚",
  );
  assert.equal(
    formatRelativeTime("2026-06-28T11:59:00.500Z", "en-US", {
      justNowLabel: "Just now",
      nowMs,
    }),
    "Just now",
  );
  assert.equal(
    formatRelativeTime("2026-06-28T11:59:00.000Z", "zh-Hans-CN", {
      justNowLabel: "刚刚",
      nowMs,
    }),
    "1 分钟前",
  );
  assert.equal(
    formatRelativeTime("2026-06-28T11:59:00.000Z", "en-US", {
      justNowLabel: "Just now",
      nowMs,
    }),
    "1 minute ago",
  );
});

test("formatRelativeTime supports narrow style for compact English units while preserving Chinese spacing", () => {
  const nowMs = Date.parse("2026-06-28T12:00:00.000Z");
  assert.equal(
    formatRelativeTime("2026-06-28T11:57:00.000Z", "en-US", { style: "narrow", nowMs }),
    "3m ago",
  );
  assert.equal(
    formatRelativeTime("2026-06-28T10:00:00.000Z", "en-US", { style: "narrow", nowMs }),
    "2h ago",
  );
  assert.equal(
    formatRelativeTime("2026-06-28T11:57:00.000Z", "zh-Hans-CN", { style: "narrow", nowMs }),
    "3 分钟前",
  );
});
