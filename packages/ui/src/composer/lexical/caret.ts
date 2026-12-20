import {
  $getRoot,
  $getSelection,
  $isLineBreakNode,
  $isParagraphNode,
  $isRangeSelection,
  $isTextNode,
  type ElementNode,
  type LexicalEditor,
  type LexicalNode,
  type TextNode,
} from "lexical";

import type { SpiritChipPayload } from "./spirit-chip-payload.js";
import { normalizeCaretForInlineAttachmentChips } from "../composer-inline-chip-caret.js";
import {
  caretAtEnd,
  mergeAdjacentTextSegments,
  plainTextOffsetToCaret,
  workspaceFilePlainToken,
  type RichSegment,
  type SegmentCaret,
} from "../composer-segment-model.js";
import { $isSpiritChipNode } from "./nodes/spirit-chip-node.js";

function getComposerParagraph(): ElementNode | null {
  const firstChild = $getRoot().getFirstChild();
  if (!$isParagraphNode(firstChild)) {
    return null;
  }
  return firstChild;
}

function chipPlainTextLength(payload: SpiritChipPayload): number {
  if (payload.kind === "workspaceFile") {
    return workspaceFilePlainToken(payload.path).length;
  }
  return 0;
}

type LexicalTarget = { node: TextNode | ElementNode; offset: number };

/** Mirror `appendTextValueToParagraph` in rich-segments-to-editor.ts — keep Lexical walk in sync. */
function skipTextSegmentNodes(value: string, children: LexicalNode[], start: number): number {
  if (value.length === 0) {
    return $isTextNode(children[start]) ? start + 1 : -1;
  }
  const lines = value.split("\n");
  let index = start;
  for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
    const line = lines[lineIndex]!;
    if (line.length > 0) {
      if (!$isTextNode(children[index])) {
        return -1;
      }
      index += 1;
    }
    if (lineIndex < lines.length - 1) {
      if (!$isLineBreakNode(children[index])) {
        return -1;
      }
      index += 1;
    }
  }
  return index;
}

function skipSegmentNodes(segment: RichSegment, children: LexicalNode[], start: number): number {
  if (segment.kind === "text") {
    return skipTextSegmentNodes(segment.value, children, start);
  }
  return $isSpiritChipNode(children[start]) ? start + 1 : -1;
}

function textSegmentOffsetToLexical(
  paragraph: ElementNode,
  value: string,
  children: LexicalNode[],
  startChild: number,
  offset: number,
): LexicalTarget | null {
  const lines = value.split("\n");
  let childIndex = startChild;

  for (const line of lines) {
    if (line.length > 0) {
      const node = children[childIndex];
      if (!$isTextNode(node)) {
        return null;
      }
      if (offset <= line.length) {
        return { node, offset };
      }
      childIndex += 1;
    } else if (offset === 0) {
      // Empty lines, including the gap between a chip and a break, have no text node.
      return { node: paragraph, offset: childIndex };
    }
    if (!$isLineBreakNode(children[childIndex])) {
      return null;
    }
    offset -= line.length + 1;
    childIndex += 1;
  }
  return null;
}

/** SpiritChipNode cannot be a RangeSelection anchor (both text and element anchors throw), so a chip-segment caret maps to the adjacent text. */
function caretAdjacentToChip(segs: RichSegment[], chipIndex: number): SegmentCaret {
  const merged = mergeAdjacentTextSegments(segs);
  const textAfter = merged.findIndex((s, i) => i > chipIndex && s.kind === "text");
  if (textAfter >= 0) {
    const textSeg = merged[textAfter];
    const offset = textSeg?.kind === "text" && textSeg.value.startsWith(" ") ? 1 : 0;
    return { segmentIndex: textAfter, offset };
  }
  for (let i = chipIndex - 1; i >= 0; i -= 1) {
    const seg = merged[i];
    if (seg?.kind === "text") {
      return { segmentIndex: i, offset: seg.value.length };
    }
  }
  return { segmentIndex: Math.min(chipIndex + 1, merged.length), offset: 0 };
}

function resolveSegmentCaretForLexical(segs: RichSegment[], caret: SegmentCaret): SegmentCaret {
  const merged = mergeAdjacentTextSegments(segs);
  const normalized = normalizeCaretForInlineAttachmentChips(merged, caret);
  const at = merged[normalized.segmentIndex];
  if (at && at.kind !== "text") {
    return caretAdjacentToChip(merged, normalized.segmentIndex);
  }
  return normalized;
}

function segmentCaretToLexicalTarget(
  paragraph: ElementNode,
  segments: RichSegment[],
  caret: SegmentCaret,
): LexicalTarget | null {
  const merged = mergeAdjacentTextSegments(segments);
  const segmentIndex = Math.min(Math.max(caret.segmentIndex, 0), merged.length);
  const caretOffset = Math.max(0, caret.offset);
  const children = paragraph.getChildren();
  let childIndex = 0;

  for (let index = 0; index < segmentIndex; index += 1) {
    childIndex = skipSegmentNodes(merged[index]!, children, childIndex);
    if (childIndex < 0) {
      return null;
    }
  }

  const segment = merged[segmentIndex];
  if (!segment) {
    for (let index = children.length - 1; index >= 0; index -= 1) {
      const node = children[index];
      if ($isTextNode(node)) {
        return { node, offset: node.getTextContentSize() };
      }
    }
    return null;
  }

  if (segment.kind === "text") {
    return textSegmentOffsetToLexical(
      paragraph,
      segment.value,
      children,
      childIndex,
      Math.min(caretOffset, segment.value.length),
    );
  }

  return segmentCaretToLexicalTarget(paragraph, merged, caretAdjacentToChip(merged, segmentIndex));
}

function locateAnchorInTextSegment(
  value: string,
  children: LexicalNode[],
  startChild: number,
  anchorNode: LexicalNode,
  anchorOffset: number,
  segmentIndex: number,
): SegmentCaret | null {
  const anchorKey = anchorNode.getKey();
  if (value.length === 0) {
    const node = children[startChild];
    if ($isTextNode(node) && (node.getKey() === anchorKey || node.isParentOf(anchorNode))) {
      return { segmentIndex, offset: anchorOffset };
    }
    return null;
  }

  const lines = value.split("\n");
  let childIndex = startChild;
  let plain = 0;

  for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
    const line = lines[lineIndex]!;
    if (line.length > 0) {
      const node = children[childIndex];
      if ($isTextNode(node) && (node.getKey() === anchorKey || node.isParentOf(anchorNode))) {
        return { segmentIndex, offset: plain + anchorOffset };
      }
      plain += line.length;
      childIndex += 1;
    }
    if (lineIndex < lines.length - 1) {
      const breakNode = children[childIndex];
      if ($isLineBreakNode(breakNode) && breakNode.getKey() === anchorKey) {
        return { segmentIndex, offset: plain };
      }
      plain += 1;
      childIndex += 1;
    }
  }
  return null;
}

function lexicalAnchorToSegmentCaret(
  paragraph: ElementNode,
  segments: RichSegment[],
  anchorNode: LexicalNode,
  anchorOffset: number,
): SegmentCaret | null {
  const merged = mergeAdjacentTextSegments(segments);
  const children = paragraph.getChildren();

  // A paragraph offset counts children. Keep its segment boundary because two
  // sides of a session reference share the same plain-text offset.
  if (anchorNode === paragraph) {
    let start = 0;
    for (const [segmentIndex, segment] of merged.entries()) {
      if (anchorOffset === start) {
        return { segmentIndex, offset: 0 };
      }
      const end = skipSegmentNodes(segment, children, start);
      if (end < 0) {
        return null;
      }
      if (segment.kind === "text" && anchorOffset <= end) {
        let offset = 0;
        for (let index = start; index < anchorOffset; index += 1) {
          offset += children[index]!.getTextContentSize();
        }
        return { segmentIndex, offset };
      }
      start = end;
    }
    return caretAtEnd(merged);
  }

  const anchorKey = anchorNode.getKey();
  let childIndex = 0;

  for (let segmentIndex = 0; segmentIndex < merged.length; segmentIndex += 1) {
    const segment = merged[segmentIndex]!;
    if (segment.kind === "text") {
      const caret = locateAnchorInTextSegment(
        segment.value,
        children,
        childIndex,
        anchorNode,
        anchorOffset,
        segmentIndex,
      );
      if (caret) {
        return caret;
      }
      childIndex = skipTextSegmentNodes(segment.value, children, childIndex);
      if (childIndex < 0) {
        return null;
      }
      continue;
    }

    const chip = children[childIndex];
    if ($isSpiritChipNode(chip) && chip.getKey() === anchorKey) {
      return caretAdjacentToChip(merged, segmentIndex);
    }
    childIndex = skipSegmentNodes(segment, children, childIndex);
    if (childIndex < 0) {
      return null;
    }
  }

  return caretAtEnd(merged);
}

/** Map Lexical caret to UTF-16 plain-text offset (matches segment model / composerText). */
export function lexicalSelectionToPlainTextOffset(editor: LexicalEditor): number | null {
  let result: number | null = null;
  editor.getEditorState().read(() => {
    const selection = $getSelection();
    if (!$isRangeSelection(selection) || !selection.isCollapsed()) {
      return;
    }
    const paragraph = getComposerParagraph();
    if (!paragraph) {
      return;
    }

    const anchorNode = selection.anchor.getNode();
    const anchorKey = anchorNode.getKey();
    let offset = 0;

    const children = paragraph.getChildren();
    for (const [index, child] of children.entries()) {
      if (anchorNode === paragraph && selection.anchor.offset === index) {
        result = offset;
        return;
      }
      if ($isTextNode(child)) {
        if (child.getKey() === anchorKey || child.isParentOf(anchorNode)) {
          result = offset + selection.anchor.offset;
          return;
        }
        offset += child.getTextContentSize();
        continue;
      }
      if ($isLineBreakNode(child)) {
        offset += 1;
        continue;
      }
      if ($isSpiritChipNode(child)) {
        if (child.getKey() === anchorKey) {
          result = offset;
          return;
        }
        offset += chipPlainTextLength(child.getPayload());
      }
    }
    if (anchorNode === paragraph) {
      result = offset;
    }
  });
  return result;
}

export function lexicalSelectionToSegmentCaret(
  editor: LexicalEditor,
  segments: RichSegment[],
): SegmentCaret | null {
  let result: SegmentCaret | null = null;
  editor.getEditorState().read(() => {
    const selection = $getSelection();
    if (!$isRangeSelection(selection) || !selection.isCollapsed()) {
      return;
    }
    const paragraph = getComposerParagraph();
    if (!paragraph) {
      return;
    }
    const anchorNode = selection.anchor.getNode();
    result = lexicalAnchorToSegmentCaret(paragraph, segments, anchorNode, selection.anchor.offset);
  });
  return result;
}

export function segmentCaretToLexicalSelection(
  editor: LexicalEditor,
  segments: RichSegment[],
  caret: SegmentCaret,
  options?: { tag?: string | string[] },
): void {
  const resolvedCaret = resolveSegmentCaretForLexical(segments, caret);
  editor.update(
    () => {
      const paragraph = getComposerParagraph();
      if (!paragraph) {
        return;
      }
      const target = segmentCaretToLexicalTarget(paragraph, segments, resolvedCaret);
      if (!target) {
        return;
      }
      target.node.select(target.offset, target.offset);
    },
    { discrete: true, ...(options?.tag ? { tag: options.tag } : {}) },
  );
}

export function focusComposerAtEnd(editor: LexicalEditor, segments: RichSegment[]): void {
  segmentCaretToLexicalSelection(editor, segments, caretAtEnd(segments));
  editor.focus();
}

export { plainTextOffsetToCaret };
