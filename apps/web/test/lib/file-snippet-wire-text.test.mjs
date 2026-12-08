import assert from "node:assert/strict";
import { test } from "vitest";

import {
  messageContentToRichSegments,
  parseMessageContentParts,
  segmentsToMessageText,
} from "@spiritagent/ui/composer";
import { fileSnippetContextText, scanFileSnippetWireBlocks } from "@spiritagent/ui/composer";

test("wire round-trips file paths containing parentheses", () => {
  const attachment = {
    id: "file-paren",
    filePath: "src/foo (copy).ts",
    lineStart: 5,
    lineEnd: 8,
    selectedText: "export {}",
  };
  const message = segmentsToMessageText([{ kind: "fileSnippet", attachment }]);
  const parts = parseMessageContentParts(message);
  assert.equal(parts.length, 1);
  assert.equal(parts[0]?.kind, "fileSnippet");
  if (parts[0]?.kind !== "fileSnippet") {
    return;
  }
  assert.equal(parts[0].filePath, "src/foo (copy).ts");
  assert.equal(parts[0].lineStart, 5);
  assert.equal(parts[0].lineEnd, 8);
});

test("segmentsToMessageText and parseMessageContentParts round-trip file snippet chips", () => {
  const attachment = {
    id: "file-1",
    filePath: "apps/desktop/src/App.tsx",
    lineStart: 42,
    lineEnd: 44,
    selectedText: "line one\nline two",
  };
  const message = segmentsToMessageText([{ kind: "fileSnippet", attachment }]);
  const parts = parseMessageContentParts(message);
  assert.equal(parts.length, 1);
  assert.equal(parts[0]?.kind, "fileSnippet");
  if (parts[0]?.kind !== "fileSnippet") {
    return;
  }
  assert.equal(parts[0].filePath, "apps/desktop/src/App.tsx");
  assert.equal(parts[0].lineStart, 42);
  assert.equal(parts[0].lineEnd, 44);
  assert.equal(parts[0].selectedText, "line one\nline two");

  const segments = messageContentToRichSegments(message, "rewind");
  assert.equal(segments.length, 1);
  assert.equal(segments[0]?.kind, "fileSnippet");
});

test("scanFileSnippetWireBlocks parses body containing standalone fence lines", () => {
  const body = ["before", "```", "after"].join("\n");
  const wire = fileSnippetContextText({
    filePath: "README.md",
    lineStart: 1,
    lineEnd: 3,
    selectedText: body,
  });
  const blocks = scanFileSnippetWireBlocks(wire);
  assert.equal(blocks.length, 1);
  assert.equal(blocks[0]?.selectedText, body);
});

test("wire round-trips paths containing line-range-like parentheses", () => {
  const attachment = {
    id: "file-suffix",
    filePath: "docs/readme (L1-2)",
    lineStart: 5,
    lineEnd: 6,
    selectedText: "note",
  };
  const message = segmentsToMessageText([{ kind: "fileSnippet", attachment }]);
  const parts = parseMessageContentParts(message);
  assert.equal(parts.length, 1);
  assert.equal(parts[0]?.kind, "fileSnippet");
  if (parts[0]?.kind !== "fileSnippet") {
    return;
  }
  assert.equal(parts[0].filePath, "docs/readme (L1-2)");
  assert.equal(parts[0].lineStart, 5);
  assert.equal(parts[0].lineEnd, 6);
});
