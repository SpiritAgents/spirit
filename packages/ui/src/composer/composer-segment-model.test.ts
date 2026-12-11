import { describe, expect, it } from "vitest";

import {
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

const sampleFileSnippet: RichSegment = {
  kind: "fileSnippet",
  attachment: {
    id: "file-1",
    filePath: "src/app.ts",
    lineStart: 10,
    lineEnd: 14,
    selectedText: "return true;",
  },
};

const sampleGitCommit: RichSegment = {
  kind: "gitCommit",
  attachment: {
    id: "commit-1",
    oid: "1234567890abcdef",
    subject: "Fix parser edge case",
    author: "Developer",
    authoredAt: "2026-01-01T00:00:00Z",
    fullMessage: "Fix parser edge case",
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

const sampleSessionRef: RichSegment = {
  kind: "sessionReference",
  path: "sessions/s-1.jsonl",
  title: "Initial refactor",
  content: "Summary",
};

const sampleSkill: RichSegment = {
  kind: "skill",
  alias: "/review",
};

const blockSegments: readonly RichSegment[] = [sampleElement, samplePrDiff];
const inlineChipSegments: readonly RichSegment[] = [
  sampleTerminal,
  sampleFileSnippet,
  sampleGitCommit,
  sampleWorkspaceFile,
  sampleSessionRef,
  sampleSkill,
];
const serializableNonTextSegments: readonly RichSegment[] = [
  ...blockSegments,
  ...inlineChipSegments,
  sampleQuote,
];
const controlSegments: readonly RichSegment[] = [
  { kind: "loop" },
  { kind: "plan" },
  { kind: "ask" },
  { kind: "debug" },
];

describe("messageSegmentSeparator", () => {
  it("returns empty string between adjacent text segments", () => {
    expect(
      messageSegmentSeparator({ kind: "text", value: "hello" }, { kind: "text", value: "world" }),
    ).toBe("");
    expect(
      messageSegmentSeparator({ kind: "text", value: "" }, { kind: "text", value: "\n\n" }),
    ).toBe("");
  });

  it("handles text before every serializable non-text segment kind", () => {
    for (const next of serializableNonTextSegments) {
      expect(messageSegmentSeparator({ kind: "text", value: "" }, next)).toBe("\n");
      expect(messageSegmentSeparator({ kind: "text", value: "hello" }, next)).toBe("\n");
      expect(messageSegmentSeparator({ kind: "text", value: "hello\n" }, next)).toBe("\n");
      expect(messageSegmentSeparator({ kind: "text", value: "hello\n\n" }, next)).toBe("");
      expect(messageSegmentSeparator({ kind: "text", value: "\n\n" }, next)).toBe("");
    }
  });

  it("handles every serializable non-text segment kind before text", () => {
    for (const prev of serializableNonTextSegments) {
      expect(messageSegmentSeparator(prev, { kind: "text", value: "" })).toBe("");
      expect(messageSegmentSeparator(prev, { kind: "text", value: "hello" })).toBe("\n");
      expect(messageSegmentSeparator(prev, { kind: "text", value: "\nhello" })).toBe("\n");
      expect(messageSegmentSeparator(prev, { kind: "text", value: "\n\nhello" })).toBe("\n");
    }
  });

  it("uses double newline between adjacent block segments", () => {
    for (const prev of blockSegments) {
      for (const next of blockSegments) {
        expect(messageSegmentSeparator(prev, next)).toBe("\n\n");
      }
    }
  });

  it("uses single newline between inline chips and blocks or other inline chips", () => {
    for (const chip of inlineChipSegments) {
      for (const otherChip of inlineChipSegments) {
        expect(messageSegmentSeparator(chip, otherChip)).toBe("\n");
      }
      for (const block of blockSegments) {
        expect(messageSegmentSeparator(chip, block)).toBe("\n");
        expect(messageSegmentSeparator(block, chip)).toBe("\n");
      }
    }
  });

  it("uses single newline when messageQuote is adjacent to any non-text segment", () => {
    for (const other of [...serializableNonTextSegments, ...controlSegments]) {
      expect(messageSegmentSeparator(sampleQuote, other)).toBe("\n");
      expect(messageSegmentSeparator(other, sampleQuote)).toBe("\n");
    }
  });

  it("uses double newline for control segments paired with text, blocks, inline chips, or controls", () => {
    for (const control of controlSegments) {
      expect(messageSegmentSeparator(control, { kind: "text", value: "hi" })).toBe("\n\n");
      expect(messageSegmentSeparator({ kind: "text", value: "hi" }, control)).toBe("\n\n");
      for (const other of [...blockSegments, ...inlineChipSegments, ...controlSegments]) {
        expect(messageSegmentSeparator(control, other)).toBe("\n\n");
        expect(messageSegmentSeparator(other, control)).toBe("\n\n");
      }
    }
  });

  it("preserves compact wire formatting in segmentsToMessageText", () => {
    const wire = segmentsToMessageText([
      { kind: "text", value: "Review\n\n" },
      sampleWorkspaceFile,
      sampleTerminal,
      { kind: "text", value: "please" },
    ]);
    expect(wire).toContain("Review\n\n```file:packages/ui/src/index.ts");
    expect(wire).not.toContain("```\n\n```terminal");
    expect(wire.endsWith("\nplease")).toBe(true);
  });
});
