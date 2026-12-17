import assert from "node:assert/strict";
import { test } from "vitest";
import { parseHTML } from "linkedom";

const { window } = parseHTML("<!doctype html><html><body></body></html>");
globalThis.Node = window.Node;
globalThis.HTMLElement = window.HTMLElement;
globalThis.document = window.document;
if (typeof window.getSelection === "function") {
  globalThis.getSelection = window.getSelection.bind(window);
}
if (typeof globalThis.MutationObserver === "undefined") {
  globalThis.MutationObserver = class MutationObserver {
    observe() {}
    disconnect() {}
    takeRecords() {
      return [];
    }
  };
}

const { createComposerLexicalEditor, richSegmentsToEditorState } =
  await import("@spiritagent/ui/composer");
const { caretAtEnd, insertSegmentAtCaret, segmentsToPlainText } =
  await import("@spiritagent/ui/composer");
const { lexicalSelectionToSegmentCaret, segmentCaretToLexicalSelection } =
  await import("@spiritagent/ui/composer");

const multilineSegments = [
  {
    kind: "text",
    value:
      "First line of the verse\nSecond line of the verse\nThird line of the verse\nHere I want to quote a sentence, caret goes right here:",
  },
];

test("zero-width chip caret disambiguates trailing text from preceding text end", () => {
  const segments = [
    { kind: "text", value: "hello" },
    { kind: "skill", alias: "review-diff" },
    { kind: "text", value: " world" },
  ];
  const editor = createComposerLexicalEditor();
  richSegmentsToEditorState(segments, editor);

  segmentCaretToLexicalSelection(editor, segments, { segmentIndex: 0, offset: 5 });
  assert.deepEqual(lexicalSelectionToSegmentCaret(editor, segments), {
    segmentIndex: 0,
    offset: 5,
  });

  segmentCaretToLexicalSelection(editor, segments, { segmentIndex: 2, offset: 0 });
  assert.deepEqual(lexicalSelectionToSegmentCaret(editor, segments), {
    segmentIndex: 2,
    offset: 0,
  });
});

test("insertSegmentAtCaret uses segment-model caret after multiline end selection", () => {
  const editor = createComposerLexicalEditor();
  richSegmentsToEditorState(multilineSegments, editor);
  segmentCaretToLexicalSelection(editor, multilineSegments, caretAtEnd(multilineSegments));

  const caret = lexicalSelectionToSegmentCaret(editor, multilineSegments);
  assert.ok(caret);
  const { segments } = insertSegmentAtCaret(multilineSegments, caret, {
    kind: "fileSnippet",
    attachment: {
      id: "snip-1",
      filePath: "README.md",
      lineStart: 1,
      lineEnd: 1,
      selectedText: "quote",
    },
  });
  const chipIndex = segments.findIndex((segment) => segment.kind === "fileSnippet");
  assert.ok(chipIndex >= 0);
  const textBeforeChip = segmentsToPlainText(segments.slice(0, chipIndex));
  assert.ok(textBeforeChip.endsWith("caret goes right here:"));
});
