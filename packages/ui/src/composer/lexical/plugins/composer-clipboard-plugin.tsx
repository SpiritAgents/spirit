import { useEffect, useLayoutEffect, useRef, type ClipboardEvent } from "react";
import { useLexicalComposerContext } from "@lexical/react/LexicalComposerContext";
import {
  $createLineBreakNode,
  $createParagraphNode,
  $createTextNode,
  $getRoot,
  $getSelection,
  $isNodeSelection,
  $isParagraphNode,
  $isRangeSelection,
  $isTextNode,
  COMMAND_PRIORITY_HIGH,
  PASTE_COMMAND,
  type LexicalNode,
  type ParagraphNode,
  type RangeSelection,
} from "lexical";

const LEXICAL_JSON_MIME = "application/x-lexical-editor";

type ComposerClipboardPluginProps = {
  onPaste?: (e: ClipboardEvent<HTMLDivElement>) => void;
};

function insertMultilineNodesIntoParagraph(
  paragraph: ParagraphNode,
  selection: RangeSelection,
  lines: readonly string[],
): void {
  if (!selection.isCollapsed()) {
    selection.removeText();
  }
  const nodes: LexicalNode[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]!;
    if (line.length > 0) {
      nodes.push($createTextNode(line));
    }
    if (index < lines.length - 1) {
      nodes.push($createLineBreakNode());
    }
  }
  if (nodes.length === 0) {
    return;
  }

  const anchorNode = selection.anchor.getNode();
  const anchorOffset = selection.anchor.offset;

  // Splice nodes directly into the single paragraph in O(N) instead of selection.insertNodes
  // (which re-normalizes selection on every node) while keeping existing SpiritChipNodes intact.
  let insertAfterNode: LexicalNode | null = null;
  let insertBeforeNode: LexicalNode | null = null;
  if ($isTextNode(anchorNode) && anchorNode.getParent() === paragraph) {
    const textLength = anchorNode.getTextContentSize();
    if (anchorOffset === 0) {
      insertBeforeNode = anchorNode;
    } else if (anchorOffset >= textLength) {
      insertAfterNode = anchorNode;
    } else {
      const [before] = anchorNode.splitText(anchorOffset);
      insertAfterNode = before ?? anchorNode;
    }
  } else if (anchorNode === paragraph) {
    const childAtOffset = paragraph.getChildAtIndex(anchorOffset);
    if (childAtOffset) {
      insertBeforeNode = childAtOffset;
    } else {
      insertAfterNode = paragraph.getLastChild();
    }
  } else {
    selection.insertNodes(nodes);
    return;
  }

  if (insertBeforeNode) {
    for (const node of nodes) {
      insertBeforeNode.insertBefore(node);
    }
  } else if (insertAfterNode) {
    let cursor = insertAfterNode;
    for (const node of nodes) {
      cursor.insertAfter(node);
      cursor = node;
    }
  } else {
    paragraph.append(...nodes);
  }

  const lastInserted = nodes[nodes.length - 1]!;
  if ($isTextNode(lastInserted)) {
    lastInserted.selectEnd();
  } else {
    const nextOffset = lastInserted.getIndexWithinParent() + 1;
    paragraph.select(nextOffset, nextOffset);
  }
}

/**
 * Copy is not intercepted: left to the Lexical default pipeline (text/plain uses the
 * canonical text from SpiritChipNode.getTextContent, text/html uses exportDOM, and an
 * application/x-lexical-editor JSON is attached).
 * Paste is only passed through to RichTextPlugin when it carries Lexical JSON, which natively
 * restores chip nodes (payload fully preserved); plain text is inserted directly into the
 * single Lexical paragraph so existing SpiritChipNodes are not torn down and remounted.
 */
export function ComposerClipboardPlugin({ onPaste }: ComposerClipboardPluginProps) {
  const [editor] = useLexicalComposerContext();
  const onPasteRef = useRef(onPaste);
  useLayoutEffect(() => {
    onPasteRef.current = onPaste;
  }, [onPaste]);

  useEffect(() => {
    // RichTextPlugin also registers at EDITOR priority and earlier; returning true at the same priority short-circuits it, so the host's image-paste onPaste would never run
    return editor.registerCommand(
      PASTE_COMMAND,
      (event) => {
        if (!(event instanceof ClipboardEvent)) {
          return false;
        }
        const clipboardEvent = event;
        const hostOnPaste = onPasteRef.current;
        if (hostOnPaste) {
          // Lexical's PASTE_COMMAND delivers a native DOM ClipboardEvent; the host callback expects React's wrapper type.
          hostOnPaste(clipboardEvent as unknown as ClipboardEvent<HTMLDivElement>);
        }
        if (clipboardEvent.defaultPrevented) {
          return true;
        }

        if (clipboardEvent.clipboardData?.getData(LEXICAL_JSON_MIME)) {
          return false;
        }

        const plain = clipboardEvent.clipboardData?.getData("text/plain");
        if (!plain) {
          return false;
        }
        clipboardEvent.preventDefault();
        const normalized = plain.replace(/\r\n?/g, "\n");
        editor.update(() => {
          const root = $getRoot();
          const firstChild = root.getFirstChild();
          const paragraph = $isParagraphNode(firstChild) ? firstChild : $createParagraphNode();
          if (!paragraph.isAttached()) {
            root.append(paragraph);
          }
          let selection = $getSelection();
          if ($isNodeSelection(selection)) {
            const selectedNodes = selection.getNodes();
            const firstSelected = selectedNodes[0];
            if (firstSelected && firstSelected.getParent() === paragraph) {
              const offset = firstSelected.getIndexWithinParent();
              for (const node of selectedNodes) {
                node.remove();
              }
              paragraph.select(offset, offset);
              selection = $getSelection();
            } else {
              paragraph.selectEnd();
              selection = $getSelection();
            }
          } else if (!$isRangeSelection(selection)) {
            paragraph.selectEnd();
            selection = $getSelection();
          }
          if (!$isRangeSelection(selection)) {
            return;
          }
          if (!normalized.includes("\n")) {
            selection.insertText(normalized);
            return;
          }
          insertMultilineNodesIntoParagraph(paragraph, selection, normalized.split("\n"));
        });
        return true;
      },
      COMMAND_PRIORITY_HIGH,
    );
  }, [editor]);

  return null;
}
