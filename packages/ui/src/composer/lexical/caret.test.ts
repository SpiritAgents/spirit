import { createHeadlessEditor } from "@lexical/headless";
import { $createRangeSelection, $getRoot, $isElementNode, $setSelection } from "lexical";
import { describe, expect, it } from "vitest";

import type { RichSegment } from "../composer-segment-model.js";
import { richSegmentsToEditorState } from "./bridge/rich-segments-to-editor.js";
import {
  lexicalSelectionToPlainTextOffset,
  lexicalSelectionToSegmentCaret,
  plainTextOffsetToCaret,
  segmentCaretToLexicalSelection,
} from "./caret.js";
import { COMPOSER_LEXICAL_NODES } from "./composer-lexical-config.js";

function createTestEditor() {
  return createHeadlessEditor({
    namespace: "spirit-caret-test",
    nodes: [...COMPOSER_LEXICAL_NODES],
    onError(error) {
      throw error;
    },
  });
}

describe("lexical caret math helpers", () => {
  it("round-trips plain text offsets across multiline text segments", () => {
    const editor = createTestEditor();
    const value = "\nalpha\nbeta\n\ngamma\n";
    const segments: RichSegment[] = [{ kind: "text", value }];
    richSegmentsToEditorState(segments, editor);

    for (let offset = 0; offset <= value.length; offset += 1) {
      segmentCaretToLexicalSelection(editor, segments, { segmentIndex: 0, offset });
      expect(lexicalSelectionToSegmentCaret(editor, segments)).toEqual({
        segmentIndex: 0,
        offset,
      });
      expect(lexicalSelectionToPlainTextOffset(editor)).toBe(offset);
    }
  });

  it("accounts for workspaceFile token length in plain text offsets", () => {
    const editor = createTestEditor();
    const segments: RichSegment[] = [
      { kind: "text", value: "see " },
      { kind: "workspaceFile", path: "src/app.ts" },
      { kind: "text", value: " tail" },
    ];
    richSegmentsToEditorState(segments, editor);

    segmentCaretToLexicalSelection(editor, segments, { segmentIndex: 2, offset: 3 });
    expect(lexicalSelectionToSegmentCaret(editor, segments)).toEqual({
      segmentIndex: 2,
      offset: 3,
    });
    expect(lexicalSelectionToPlainTextOffset(editor)).toBe("see @src/app.ts ta".length);
    expect(plainTextOffsetToCaret(segments, "see @src/app.ts ta".length)).toEqual({
      segmentIndex: 2,
      offset: 3,
    });
  });

  it("snaps carets targeting a chip segment to adjacent editable text", () => {
    const editor = createTestEditor();
    const segments: RichSegment[] = [
      { kind: "skill", alias: "/review" },
      { kind: "text", value: " draft" },
    ];
    richSegmentsToEditorState(segments, editor);

    segmentCaretToLexicalSelection(editor, segments, { segmentIndex: 0, offset: 0 });
    expect(lexicalSelectionToSegmentCaret(editor, segments)).toEqual({
      segmentIndex: 1,
      offset: 1,
    });
    expect(lexicalSelectionToPlainTextOffset(editor)).toBe(1);
  });

  it("maps paragraph element-anchor selections on blank lines back to segment carets", () => {
    const editor = createTestEditor();
    const segments: RichSegment[] = [{ kind: "text", value: "first\n\nsecond" }];
    richSegmentsToEditorState(segments, editor);

    editor.update(
      () => {
        const paragraph = $getRoot().getFirstChild();
        expect(paragraph).not.toBeNull();
        const selection = $createRangeSelection();
        // Children are: TextNode("first") [0], LineBreakNode [1], LineBreakNode [2], TextNode("second") [3].
        // Anchor offset 2 sits on the blank middle line after the first LineBreakNode.
        selection.anchor.set(paragraph!.getKey(), 2, "element");
        selection.focus.set(paragraph!.getKey(), 2, "element");
        $setSelection(selection);
      },
      { discrete: true },
    );

    expect(lexicalSelectionToSegmentCaret(editor, segments)).toEqual({
      segmentIndex: 0,
      offset: "first\n".length,
    });
  });

  it("returns null when selection is not collapsed", () => {
    const editor = createTestEditor();
    const segments: RichSegment[] = [{ kind: "text", value: "hello" }];
    richSegmentsToEditorState(segments, editor);

    editor.update(
      () => {
        const paragraph = $getRoot().getFirstChild();
        expect($isElementNode(paragraph)).toBe(true);
        const textNode = $isElementNode(paragraph) ? paragraph.getFirstChild() : null;
        expect(textNode).not.toBeNull();
        const selection = $createRangeSelection();
        selection.anchor.set(textNode!.getKey(), 0, "text");
        selection.focus.set(textNode!.getKey(), 3, "text");
        $setSelection(selection);
      },
      { discrete: true },
    );

    expect(lexicalSelectionToPlainTextOffset(editor)).toBeNull();
    expect(lexicalSelectionToSegmentCaret(editor, segments)).toBeNull();
  });
});
