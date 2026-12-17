import { describe, expect, it } from "vitest";

import { isValidDesktopAutomationSchedule } from "./automation-schedule.js";
import { isValidDesktopAutomationTrigger } from "./automation-trigger.js";
import { parseChipNavigateMeta } from "./composer-chip-navigate-meta.js";
import { markdownToPlainText } from "./markdown-plain-text.js";
import { isEmptyModelRef, modelRefsEqual, parseModelContextLength } from "../model-ref.js";

describe("composer chip navigate meta parser", () => {
  it("parses valid entries, normalizes fields, and rejects malformed inputs", () => {
    expect(parseChipNavigateMeta(null)).toBeUndefined();
    expect(parseChipNavigateMeta([])).toBeUndefined();
    expect(parseChipNavigateMeta([{ kind: "unknown" }])).toBeUndefined();
    expect(parseChipNavigateMeta([null])).toBeUndefined();

    const parsed = parseChipNavigateMeta([
      {
        kind: "workspaceFile",
        sourceTabId: "  tab-9  ",
      },
      {
        kind: "messageQuote",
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
      { kind: "workspaceFile", sourceTabId: "tab-9" },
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
        weekday: 7,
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
    expect(
      markdownToPlainText("## Heading\n\nParagraph with **bold**, <b>HTML</b> and `code`."),
    ).toBe("Heading Paragraph with bold, HTML and code.");
    expect(markdownToPlainText("- Item 1\n- Item 2\n\n> Quote")).toBe("Item 1 Item 2 Quote");
    expect(markdownToPlainText("```ts\nconst a = 1;\n```")).toBe("const a = 1;");
  });
});

describe("model-ref helpers and parseModelContextLength", () => {
  it("requires a non-empty provider and distinguishes the same model across providers", () => {
    expect(isEmptyModelRef(undefined)).toBe(true);
    expect(isEmptyModelRef({ providerId: "  ", name: "model-a" })).toBe(true);
    expect(isEmptyModelRef({ providerId: "prov-a", name: "model-a" })).toBe(false);

    const refA = { providerId: "prov-a", name: "model-a" };
    const refA2 = { providerId: "prov-a", name: "model-a" };
    const refB = { providerId: "prov-b", name: "model-a" };
    expect(modelRefsEqual(refA, refA2)).toBe(true);
    expect(modelRefsEqual(refA, refB)).toBe(false);
    expect(modelRefsEqual(refA, undefined)).toBe(false);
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
