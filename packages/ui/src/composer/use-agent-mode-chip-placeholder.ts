import { useLayoutEffect, useState, type RefObject } from "react";
import type { LexicalEditor } from "lexical";

import {
  caretAfterAgentModeChip,
  currentAgentModeSegment,
  type AgentModeChipKind,
} from "./composer-agent-mode-segments.js";
import type { RichSegment, SegmentCaret } from "./composer-segment-model.js";

const AGENT_MODE_CHIP_SELECTOR =
  "[data-chip-kind='plan'],[data-chip-kind='ask'],[data-chip-kind='debug']";

/** getBoundingClientRect deltas are already local CSS px under native Chromium page zoom. */
function shellLocalLeftFromViewportDelta(delta: number): number {
  return delta;
}

function isLexicalChipDomNode(node: Node): boolean {
  return node instanceof HTMLElement && node.querySelector(AGENT_MODE_CHIP_SELECTOR) !== null;
}

function skipTextSegmentDomInParagraph(
  paragraph: HTMLElement,
  startChildIdx: number,
  segText: string,
): number {
  let plain = 0;
  const children = paragraph.childNodes;
  for (let index = startChildIdx; index < children.length; index += 1) {
    const node = children[index];
    if (node instanceof HTMLElement && isLexicalChipDomNode(node)) {
      return index;
    }
    if (node.nodeType === Node.TEXT_NODE) {
      plain += node.textContent?.length ?? 0;
    }
    if (plain >= segText.length) {
      return index + 1;
    }
  }
  return children.length;
}

function placeReadOnlyRangeInTextSegment(
  paragraph: HTMLElement,
  startChildIdx: number,
  segText: string,
  targetOffset: number,
  range: Range,
): boolean {
  let plain = 0;
  const target = Math.max(0, Math.min(targetOffset, segText.length));
  const children = paragraph.childNodes;

  for (let index = startChildIdx; index < children.length; index += 1) {
    const node = children[index];
    if (node instanceof HTMLElement && isLexicalChipDomNode(node)) {
      break;
    }
    if (node.nodeType === Node.TEXT_NODE) {
      const len = node.textContent?.length ?? 0;
      const segmentRemaining = segText.length - plain;
      const effectiveLen = Math.min(len, segmentRemaining);
      if (target <= plain + effectiveLen) {
        range.setStart(node, target - plain);
        range.collapse(true);
        return true;
      }
      plain += len;
    }
  }
  return false;
}

function measureReadOnlyDomCaretLeft(
  editorEl: HTMLElement,
  segments: RichSegment[],
  caret: SegmentCaret,
  shellRect: DOMRect,
  chipRightInShell: number,
): number | null {
  const paragraph = editorEl.querySelector(":scope > p");
  if (!(paragraph instanceof HTMLElement)) {
    return null;
  }

  const range = document.createRange();
  const index = Math.min(Math.max(caret.segmentIndex, 0), Math.max(segments.length - 1, 0));
  let childIdx = 0;
  let segIdx = 0;
  let placed = false;

  while (segIdx < segments.length && childIdx < paragraph.childNodes.length) {
    const seg = segments[segIdx];
    const node = paragraph.childNodes[childIdx];
    if (!seg || !node) {
      break;
    }

    if (seg.kind === "text") {
      if (segIdx === index) {
        placed = placeReadOnlyRangeInTextSegment(
          paragraph,
          childIdx,
          seg.value,
          caret.offset,
          range,
        );
        break;
      }
      childIdx = skipTextSegmentDomInParagraph(paragraph, childIdx, seg.value);
      segIdx += 1;
      continue;
    }

    if (segIdx === index && caret.offset === 0) {
      range.setStartAfter(node);
      range.collapse(true);
      placed = true;
      break;
    }

    childIdx += 1;
    segIdx += 1;
  }

  if (!placed) {
    return null;
  }

  const left = range.getBoundingClientRect().left - shellRect.left;
  return left >= chipRightInShell - 1 ? shellLocalLeftFromViewportDelta(left) : null;
}

function measureAgentModeChipPlaceholderLeft(
  shell: HTMLElement,
  editorEl: HTMLElement,
  segments: RichSegment[],
): {
  left: number | null;
  source: "no-chip" | "selection" | "dom-caret" | "chip-right-fallback" | "default-padding";
  chipWidth: number | null;
  selectionLeftInShell: number | null;
  chipRightInShell: number | null;
  publishable: boolean;
} {
  const chip = editorEl.querySelector(AGENT_MODE_CHIP_SELECTOR);
  if (!(chip instanceof HTMLElement)) {
    return {
      left: null,
      source: "no-chip",
      chipWidth: null,
      selectionLeftInShell: null,
      chipRightInShell: null,
      publishable: false,
    };
  }

  const shellRect = shell.getBoundingClientRect();
  const editorRect = editorEl.getBoundingClientRect();
  const editorPaddingLeft = parseFloat(getComputedStyle(editorEl).paddingLeft) || 0;
  const defaultPlaceholderLeft =
    editorPaddingLeft + shellLocalLeftFromViewportDelta(editorRect.left - shellRect.left);
  const chipRect = chip.getBoundingClientRect();
  const chipRightInShell = chipRect.right - shellRect.left;
  const chipWidth = chipRect.width;

  const selection = window.getSelection();
  if (selection && selection.rangeCount > 0 && editorEl.contains(selection.anchorNode)) {
    const selectionLeftInShell =
      selection.getRangeAt(0).cloneRange().getBoundingClientRect().left - shellRect.left;
    if (selectionLeftInShell >= chipRightInShell - 1) {
      return {
        left: shellLocalLeftFromViewportDelta(selectionLeftInShell),
        source: "selection",
        chipWidth,
        selectionLeftInShell,
        chipRightInShell,
        publishable: true,
      };
    }
  }

  const caret = caretAfterAgentModeChip(segments);
  const domCaretLeft = measureReadOnlyDomCaretLeft(
    editorEl,
    segments,
    caret,
    shellRect,
    chipRightInShell,
  );
  if (domCaretLeft !== null) {
    return {
      left: domCaretLeft,
      source: "dom-caret",
      chipWidth,
      selectionLeftInShell: domCaretLeft,
      chipRightInShell,
      publishable: true,
    };
  }

  if (chipWidth > 0) {
    return {
      left: shellLocalLeftFromViewportDelta(chipRightInShell),
      source: "chip-right-fallback",
      chipWidth,
      selectionLeftInShell: null,
      chipRightInShell,
      publishable: false,
    };
  }

  return {
    left: defaultPlaceholderLeft,
    source: "default-padding",
    chipWidth,
    selectionLeftInShell: null,
    chipRightInShell,
    publishable: false,
  };
}

export function useAgentModeChipPlaceholderLeft(options: {
  editor: LexicalEditor;
  shellRef: RefObject<HTMLDivElement | null>;
  contentEditableRef: RefObject<HTMLDivElement | null>;
  segments: RichSegment[];
  segmentsRef: RefObject<RichSegment[]>;
  showAgentModeChipPlaceholder: boolean;
}): number | null {
  const {
    editor,
    shellRef,
    contentEditableRef,
    segments,
    segmentsRef,
    showAgentModeChipPlaceholder,
  } = options;

  const [placeholderEpoch, setPlaceholderEpoch] = useState(0);
  const [prevShowPlaceholder, setPrevShowPlaceholder] = useState(showAgentModeChipPlaceholder);
  if (prevShowPlaceholder !== showAgentModeChipPlaceholder) {
    setPrevShowPlaceholder(showAgentModeChipPlaceholder);
    if (showAgentModeChipPlaceholder) {
      setPlaceholderEpoch((epoch) => epoch + 1);
    }
  }

  const [measuredPlaceholder, setMeasuredPlaceholder] = useState<{
    epoch: number;
    kind: AgentModeChipKind | null;
    left: number;
  } | null>(null);
  const pinnedAgentModeChipKind = currentAgentModeSegment(segments);

  useLayoutEffect(() => {
    if (!showAgentModeChipPlaceholder) {
      return;
    }

    const shell = shellRef.current;
    const editorEl = contentEditableRef.current;
    if (!shell || !editorEl) {
      return;
    }

    const measure = (targetSegments: RichSegment[]) => {
      const measured = measureAgentModeChipPlaceholderLeft(shell, editorEl, targetSegments);
      const nextLeft = measured.left;
      if (nextLeft === null || !measured.publishable) {
        return;
      }
      const chipKind = currentAgentModeSegment(targetSegments) ?? null;
      setMeasuredPlaceholder((prev) =>
        prev && prev.epoch === placeholderEpoch && prev.kind === chipKind && prev.left === nextLeft
          ? prev
          : { epoch: placeholderEpoch, kind: chipKind, left: nextLeft },
      );
    };

    const measureLatest = () => measure(segmentsRef.current);

    measure(segments);
    const unregisterUpdateListener = editor.registerUpdateListener(measureLatest);
    const observer = new ResizeObserver(measureLatest);
    observer.observe(editorEl);
    observer.observe(shell);
    window.addEventListener("resize", measureLatest);
    return () => {
      unregisterUpdateListener();
      observer.disconnect();
      window.removeEventListener("resize", measureLatest);
    };
  }, [
    contentEditableRef,
    editor,
    placeholderEpoch,
    segments,
    segmentsRef,
    shellRef,
    showAgentModeChipPlaceholder,
  ]);

  if (
    !showAgentModeChipPlaceholder ||
    !measuredPlaceholder ||
    measuredPlaceholder.epoch !== placeholderEpoch
  ) {
    return null;
  }
  if (pinnedAgentModeChipKind && measuredPlaceholder.kind !== pinnedAgentModeChipKind) {
    return null;
  }
  return measuredPlaceholder.left;
}
