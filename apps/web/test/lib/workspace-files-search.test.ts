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
