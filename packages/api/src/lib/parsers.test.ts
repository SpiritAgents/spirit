import { describe, expect, it } from "vitest";

import {
  formatDesktopAutomationTimeOfDay,
  isValidDesktopAutomationSchedule,
} from "./automation-schedule.js";
import { isValidDesktopAutomationTrigger } from "./automation-trigger.js";
import {
  cloneChipNavigateMeta,
  isNavigableComposerChipKind,
  NAVIGABLE_COMPOSER_CHIP_KINDS,
  parseChipNavigateMeta,
  spreadChipNavigateMeta,
} from "./composer-chip-navigate-meta.js";
import { markdownToPlainText } from "./markdown-plain-text.js";
import {
  DEFAULT_TRANSLUCENCY,
  isTranslucencyPreference,
  parseTranslucencyPreference,
} from "./translucency.js";
import {
  emptyModelRef,
  isEmptyModelRef,
  modelRefKey,
  modelRefsEqual,
  parseModelContextLength,
} from "../model-ref.js";

describe("translucency parser", () => {
  it("recognizes valid translucency preferences and falls back to default", () => {
    expect(DEFAULT_TRANSLUCENCY).toBe("all");
    expect(isTranslucencyPreference("off")).toBe(true);
    expect(isTranslucencyPreference("sidebar")).toBe(true);
    expect(isTranslucencyPreference("all")).toBe(true);
    expect(isTranslucencyPreference(true)).toBe(false);
    expect(isTranslucencyPreference("glass")).toBe(false);

    expect(parseTranslucencyPreference("off")).toBe("off");
    expect(parseTranslucencyPreference("sidebar")).toBe("sidebar");
    expect(parseTranslucencyPreference("all")).toBe("all");
    expect(parseTranslucencyPreference(false)).toBe(DEFAULT_TRANSLUCENCY);
    expect(parseTranslucencyPreference(undefined)).toBe(DEFAULT_TRANSLUCENCY);
  });
});

describe("composer chip navigate meta parser", () => {
  it("validates navigable chip kinds and clones/spreads safely", () => {
    for (const kind of NAVIGABLE_COMPOSER_CHIP_KINDS) {
      expect(isNavigableComposerChipKind(kind)).toBe(true);
    }
    expect(isNavigableComposerChipKind("plan")).toBe(false);

    const original = [{ kind: "workspaceFile" as const, sourceTabId: "tab-1", isPlan: true }];
    const cloned = cloneChipNavigateMeta(original);
    expect(cloned).toEqual(original);
    expect(cloned[0]).not.toBe(original[0]);

    expect(spreadChipNavigateMeta(undefined)).toEqual({});
    expect(spreadChipNavigateMeta([])).toEqual({});
    expect(spreadChipNavigateMeta(original)).toEqual({ chipNavigateMeta: original });
  });

  it("parses valid entries, normalizes fields, and rejects malformed inputs", () => {
    expect(parseChipNavigateMeta(null)).toBeUndefined();
    expect(parseChipNavigateMeta([])).toBeUndefined();
    expect(parseChipNavigateMeta([{ kind: "unknown" }])).toBeUndefined();
    expect(parseChipNavigateMeta([null])).toBeUndefined();

    const parsed = parseChipNavigateMeta([
      {
        kind: "workspaceFile",
        sourceTabId: "  tab-9  ",
        isPlan: true,
      },
      {
        kind: "messageQuote",
        isPlan: true,
        quoteSessionId: "  sess-7  ",
        quoteMessageId: 42,
        quoteOrigin: "side-chat",
      },
      {
        kind: "skill",
        sourceTabId: "   ",
        quoteMessageId: Number.NaN,
        quoteOrigin: "invalid",
      },
    ]);

    expect(parsed).toEqual([
      { kind: "workspaceFile", sourceTabId: "tab-9", isPlan: true },
      {
        kind: "messageQuote",
        quoteSessionId: "sess-7",
        quoteMessageId: 42,
        quoteOrigin: "side-chat",
      },
      { kind: "skill" },
    ]);
  });
});

describe("automation schedule and trigger validation", () => {
  it("formats time of day with zero padding", () => {
    expect(formatDesktopAutomationTimeOfDay(0, 5)).toBe("00:05");
    expect(formatDesktopAutomationTimeOfDay(9, 30)).toBe("09:30");
    expect(formatDesktopAutomationTimeOfDay(23, 59)).toBe("23:59");
  });

  it("validates hourly, daily, and weekly schedules", () => {
    expect(isValidDesktopAutomationSchedule({ kind: "hourly" })).toBe(true);
    expect(isValidDesktopAutomationSchedule({ kind: "daily", hour: 0, minute: 0 })).toBe(true);
    expect(isValidDesktopAutomationSchedule({ kind: "daily", hour: 23, minute: 59 })).toBe(true);
    expect(isValidDesktopAutomationSchedule({ kind: "daily", hour: 24, minute: 0 })).toBe(false);
    expect(isValidDesktopAutomationSchedule({ kind: "daily", hour: 12, minute: 60 })).toBe(false);
    expect(isValidDesktopAutomationSchedule({ kind: "daily", hour: 12.5, minute: 0 })).toBe(false);
    expect(
      isValidDesktopAutomationSchedule({ kind: "weekly", weekday: 6, hour: 8, minute: 15 }),
    ).toBe(true);
    expect(
      isValidDesktopAutomationSchedule({
        kind: "weekly",
        weekday: 7 as 6,
        hour: 8,
        minute: 15,
      }),
    ).toBe(false);
    expect(
      isValidDesktopAutomationSchedule({
        kind: "monthly",
        weekday: 1,
        hour: 8,
        minute: 15,
      }),
    ).toBe(false);
    expect(isValidDesktopAutomationSchedule([])).toBe(false);
    expect(isValidDesktopAutomationSchedule(null)).toBe(false);
  });

  it("validates time and extension automation triggers", () => {
    expect(isValidDesktopAutomationTrigger({ kind: "time", schedule: { kind: "hourly" } })).toBe(
      true,
    );
    expect(
      isValidDesktopAutomationTrigger({
        kind: "time",
        schedule: { kind: "daily", hour: -1, minute: 0 },
      }),
    ).toBe(false);
    expect(
      isValidDesktopAutomationTrigger({
        kind: "time",
        schedule: [],
      }),
    ).toBe(false);
    expect(
      isValidDesktopAutomationTrigger({
        kind: "extension:demo.trigger",
        config: { channel: "alerts" },
        label: "Alerts",
      }),
    ).toBe(true);
    expect(
      isValidDesktopAutomationTrigger({
        kind: "extension:demo.trigger",
        config: { channel: "alerts" },
      }),
    ).toBe(false);
    expect(
      isValidDesktopAutomationTrigger({
        kind: "extension:",
        config: { channel: "alerts" },
        label: "Empty suffix",
      }),
    ).toBe(false);
    expect(
      isValidDesktopAutomationTrigger({
        kind: "extension:demo.trigger",
        config: [] as unknown as Record<string, never>,
        label: "Invalid",
      }),
    ).toBe(false);
  });
});

describe("markdownToPlainText", () => {
  it("strips markdown syntax and collapses block boundaries into single spaces", () => {
    expect(markdownToPlainText("   \n\t  ")).toBe("");
    expect(markdownToPlainText("## Heading\n\nParagraph with **bold** and `code`.")).toBe(
      "Heading Paragraph with bold and code.",
    );
    expect(markdownToPlainText("- Item 1\n- Item 2\n\n> Quote")).toBe("Item 1 Item 2 Quote");
    expect(markdownToPlainText("```ts\nconst a = 1;\n```")).toBe("const a = 1;");
    expect(markdownToPlainText("## Title\nSubtitle")).toBe("Title Subtitle");
  });
});

describe("model-ref helpers and parseModelContextLength", () => {
  it("handles empty, equality, and composite key formatting", () => {
    const empty = emptyModelRef();
    expect(empty).toEqual({ providerId: "", name: "" });
    expect(isEmptyModelRef(empty)).toBe(true);
    expect(isEmptyModelRef(undefined)).toBe(true);
    expect(isEmptyModelRef({ providerId: "  ", name: "model-a" })).toBe(true);
    expect(isEmptyModelRef({ providerId: "prov-a", name: "model-a" })).toBe(false);

    const refA = { providerId: "prov-a", name: "model-a" };
    const refA2 = { providerId: "prov-a", name: "model-a" };
    const refB = { providerId: "prov-b", name: "model-a" };
    expect(modelRefsEqual(refA, refA2)).toBe(true);
    expect(modelRefsEqual(refA, refB)).toBe(false);
    expect(modelRefsEqual(refA, undefined)).toBe(false);
    expect(modelRefKey(refA)).toBe("prov-a::model-a");
  });

  it("parses strictly positive integer context lengths only", () => {
    expect(parseModelContextLength(128000)).toBe(128000);
    expect(parseModelContextLength(0)).toBeUndefined();
    expect(parseModelContextLength(-1024)).toBeUndefined();
    expect(parseModelContextLength(128.5)).toBeUndefined();
    expect(parseModelContextLength(Number.POSITIVE_INFINITY)).toBeUndefined();
    expect(parseModelContextLength("128000")).toBeUndefined();
    expect(parseModelContextLength(undefined)).toBeUndefined();
  });
});
