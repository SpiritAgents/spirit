import { describe, expect, it } from "vitest";

import {
  insertSegmentAtCaret,
  replaceComposerQueryInSegments,
  messageSegmentSeparator,
  segmentsToMessageText,
  type RichSegment,
} from "./composer-segment-model.js";

const sampleElement: RichSegment = {
  kind: "element",
  attachment: {
    id: "el-1",
    tagName: "button",
    outerHtml: "<button>Run</button>",
    screenshotDataUrl: "",
    pageUrl: "https://example.invalid/app",
  },
};

const samplePrDiff: RichSegment = {
  kind: "prDiff",
  attachment: {
    id: "pr-1",
    prUrl: "https://example.invalid/org/repo/pull/12",
    filename: "src/index.ts",
    lineStart: 1,
    lineEnd: 3,
    diffText: "@@ -1,1 +1,2 @@\n+const ok = true;",
    status: "open",
  },
};

const sampleTerminal: RichSegment = {
  kind: "terminalSnippet",
  attachment: {
    id: "term-1",
    terminalName: "Shell",
    lineStart: 1,
    lineEnd: 2,
    selectedText: "exit 1",
  },
};

const sampleQuote: RichSegment = {
  kind: "messageQuote",
  attachment: {
    id: "quote-1",
    selectedText: "quoted paragraph",
  },
};

const sampleWorkspaceFile: RichSegment = {
  kind: "workspaceFile",
  path: "packages/ui/src/index.ts",
};

it("keeps the caret after a repeated session reference", () => {
  const chip = {
    kind: "sessionReference",
    path: "/notes/transcript.jsonl",
    title: "Notes",
  } as const;
  const result = insertSegmentAtCaret(
    [chip, { kind: "text", value: " compare here" }],
    { segmentIndex: 1, offset: 8 },
    { ...chip },
  );
  expect(result.caret).toEqual({ segmentIndex: 3, offset: 0 });
});

it("continues typing immediately after consecutive chips at the end of a draft", () => {
  const start: RichSegment = { kind: "text", value: "参考" };
  const first = insertSegmentAtCaret([start], { segmentIndex: 0, offset: 2 }, sampleElement);
  const second = insertSegmentAtCaret(first.segments, first.caret, sampleQuote);
  const suffix: RichSegment = { kind: "text", value: "。" };
  const result = insertSegmentAtCaret(second.segments, second.caret, suffix);
  expect(result.segments).toEqual([start, sampleElement, sampleQuote, suffix]);
  expect(result.caret).toEqual({ segmentIndex: 3, offset: 1 });
  expect(segmentsToMessageText(first.segments)).toBe(segmentsToMessageText([start, sampleElement]));
});

it("replaces a slash query immediately after a zero-width chip and before typed spaces", () => {
  const prefix: RichSegment = { kind: "text", value: "查看" };
  const skill: RichSegment = { kind: "skill", alias: "/review" };
  const result = replaceComposerQueryInSegments(
    [prefix, sampleQuote, { kind: "text", value: "/re  后文" }],
    { start: 2, end: 5, raw: "/re" },
    skill,
  );
  expect(result.segments).toEqual([prefix, sampleQuote, skill, { kind: "text", value: "  后文" }]);
  expect(result.caret).toEqual({ segmentIndex: 3, offset: 0 });
});

describe("message segment boundaries", () => {
  it("preserves user paragraph breaks without adding blank lines around inline chips", () => {
    const text = (value: string): RichSegment => ({ kind: "text", value });
    expect(messageSegmentSeparator(text("start"), text("end"))).toBe("");
    expect(messageSegmentSeparator(text("start\n"), sampleWorkspaceFile)).toBe("\n");
    expect(messageSegmentSeparator(text("start\n\n"), sampleWorkspaceFile)).toBe("");
    expect(messageSegmentSeparator(sampleWorkspaceFile, text(""))).toBe("");
    expect(messageSegmentSeparator(sampleWorkspaceFile, text("end"))).toBe("\n");
  });

  it("separates consecutive blocks by a blank line and keeps quotes and chips adjacent", () => {
    expect(messageSegmentSeparator(sampleElement, samplePrDiff)).toBe("\n\n");
    expect(messageSegmentSeparator(sampleTerminal, sampleElement)).toBe("\n");
    expect(messageSegmentSeparator(sampleElement, sampleWorkspaceFile)).toBe("\n");
    expect(messageSegmentSeparator(sampleQuote, samplePrDiff)).toBe("\n");
  });

  it("preserves compact wire formatting in mixed messages", () => {
    const wire = segmentsToMessageText([
      { kind: "text", value: "Review\n\n" },
      sampleWorkspaceFile,
      sampleTerminal,
      { kind: "text", value: "please" },
    ]);
    expect(wire).toContain("Review\n\n```file:packages/ui/src/index.ts");
    expect(wire).toContain("```\n```terminal");
    expect(wire.endsWith("\nplease")).toBe(true);
  });
});
