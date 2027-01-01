import { expect, test } from "vitest";

import { computeMonacoSearchMatchRanges } from "@/components/workspace-files-tab/helpers";
import {
  ripgrepSubmatchesToCodeUnitRanges,
  truncateSearchLinePreview,
} from "@/lib/workspace-files-search";

test("editor columns count UTF-16 units across repeated multilingual hits", () => {
  const relativePath = "labels.ts";
  const match = {
    relativePath,
    lineNumber: 7,
    lineText: "é中🌿key key",
    submatches: [
      { start: 9, end: 12 },
      { start: 13, end: 16 },
    ],
  };
  expect(
    computeMonacoSearchMatchRanges(
      true,
      { query: "key", matchesByPath: new Map([[relativePath, [match]]]) },
      { kind: "workspace", relativePath },
    ),
  ).toEqual([
    { line: 7, startColumn: 5, endColumn: 8 },
    { line: 7, startColumn: 9, endColumn: 12 },
  ]);
});

test("out-of-order, overlapping and empty byte ranges retain their positions", () => {
  const ranges = [
    { start: 4, end: 7 },
    { start: 0, end: 7 },
    { start: 4, end: 4 },
  ];
  expect(ripgrepSubmatchesToCodeUnitRanges("🌿中", ranges)).toEqual([
    { start: 2, end: 3 },
    { start: 0, end: 3 },
    { start: 2, end: 2 },
  ]);
  expect(truncateSearchLinePreview("🌿中", ranges)).toEqual([{ text: "🌿中", highlighted: true }]);
});

test("preview follows the matched occurrence and keeps ellipses outside the highlight", () => {
  const line = "key" + " ".repeat(80) + "key" + "a".repeat(60);
  expect(
    truncateSearchLinePreview(line, [
      { start: 83, end: 86 },
      { start: 86, end: 146 },
    ]),
  ).toEqual([
    { text: "…" + " ".repeat(20), highlighted: false },
    { text: "key", highlighted: true },
    { text: "a".repeat(49), highlighted: true },
    { text: "…", highlighted: false },
  ]);
});

test("preview edges do not split surrogate pairs", () => {
  const line = "🌿" + "x".repeat(19) + "key" + "a".repeat(47) + "🌿";
  const preview = truncateSearchLinePreview(line, [{ start: 23, end: 26 }]);
  expect(preview.map((s) => s.text).join("")).toBe(line.slice(0, -2) + "…");
});

test("a zero-width hit does not anchor the preview ahead of the first visible match", () => {
  const line = " ".repeat(80) + "中".repeat(100);
  const hits = [
    { start: 0, end: 0 },
    { start: 80, end: 380 },
  ];
  expect(truncateSearchLinePreview(line, hits)).toEqual([
    { text: "…" + " ".repeat(20), highlighted: false },
    { text: "中".repeat(52), highlighted: true },
    { text: "…", highlighted: false },
  ]);
  expect(ripgrepSubmatchesToCodeUnitRanges(line, hits)).toEqual([
    { start: 0, end: 0 },
    { start: 80, end: 180 },
  ]);
});

test("a late out-of-order hit can move the preview to an earlier part of the line", () => {
  const line = "first" + " ".repeat(100) + "last";
  expect(
    truncateSearchLinePreview(line, [
      { start: 105, end: 109 },
      { start: 0, end: 5 },
    ]),
  ).toEqual([
    { text: "first", highlighted: true },
    { text: " ".repeat(67) + "…", highlighted: false },
  ]);
});

test("the last visible match survives a full preview of three-byte characters", () => {
  const line = "中".repeat(73);
  expect(
    truncateSearchLinePreview(line, [
      { start: 0, end: 3 },
      { start: 213, end: 216 },
      { start: 216, end: 219 },
    ]),
  ).toEqual([
    { text: "中", highlighted: true },
    { text: "中".repeat(70), highlighted: false },
    { text: "中", highlighted: true },
    { text: "…", highlighted: false },
  ]);
});
