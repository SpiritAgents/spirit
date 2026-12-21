import {
  useRef,
  useEffect,
  useLayoutEffect,
  useCallback,
  useState,
  forwardRef,
  useMemo,
  type KeyboardEvent,
  type ClipboardEvent,
  type ReactNode,
} from "react";
import { LexicalComposer } from "@lexical/react/LexicalComposer";
import { RichTextPlugin } from "@lexical/react/LexicalRichTextPlugin";
import { ContentEditable } from "@lexical/react/LexicalContentEditable";
import { HistoryPlugin } from "@lexical/react/LexicalHistoryPlugin";
import { LexicalErrorBoundary } from "@lexical/react/LexicalErrorBoundary";
import { useLexicalComposerContext } from "@lexical/react/LexicalComposerContext";
import { $getRoot, type LexicalEditor } from "lexical";

import { cn } from "../cn.js";
import { useDirection } from "../direction.js";
import type { BrowserElementAttachment } from "./browser-element-attachment.js";
import type { RichSegment } from "./composer-segment-model.js";
import { COMPOSER_LEXICAL_NODES } from "./lexical/composer-lexical-config.js";
import { composerHostSyncTagsForEditor } from "./lexical/host-sync.js";
import { ComposerClipboardPlugin } from "./lexical/plugins/composer-clipboard-plugin.js";
import { ComposerCommandsPlugin } from "./lexical/plugins/composer-commands-plugin.js";
import { ComposerNoInlineFormatPlugin } from "./lexical/plugins/composer-no-inline-format-plugin.js";
import { ComposerOnChangePlugin } from "./lexical/plugins/composer-on-change-plugin.js";
import { ComposerSegmentsHydratePlugin } from "./lexical/plugins/composer-segments-hydrate-plugin.js";
import {
  handleSuggestionKeyDown,
  type ComposerSuggestionMenuState,
} from "./suggestion-navigation.js";
import { useComposerKeyDownCommand } from "./use-composer-keydown-command.js";
import {
  useComposerRichInputHandle,
  type ComposerRichInputHandle,
  type InsertSkillChipOptions,
} from "./use-composer-rich-input-handle.js";
import { useComposerSegmentSync } from "./use-composer-segment-sync.js";

export type { ActiveWorkspaceFileReferenceQuery, RichSegment } from "./composer-segment-model.js";
export {
  segmentsToAttachments,
  segmentsToMessageText,
  segmentsToPlainText,
} from "./composer-segment-model.js";
export type { ComposerRichInputHandle, InsertSkillChipOptions };

const COMPOSER_PLACEHOLDER_BASE_CLASS =
  "pointer-events-none absolute text-sm leading-relaxed text-foreground-subtle select-none";
const COMPOSER_PLACEHOLDER_CLASS = `${COMPOSER_PLACEHOLDER_BASE_CLASS} top-2.5 end-3`;
const COMPOSER_PLACEHOLDER_COMPACT_CLASS = `${COMPOSER_PLACEHOLDER_BASE_CLASS} top-[2.5px] end-1.5 truncate`;

type Props = {
  /** Controlled rich segments; parent is source of truth. */
  segments: readonly RichSegment[];
  onSegmentsChange(segments: RichSegment[]): void;
  elementAttachments?: readonly BrowserElementAttachment[];
  placeholder?: string;
  suggestionListId?: string;
  suggestionMenu?: ComposerSuggestionMenuState;
  readOnly?: boolean;
  className?: string;
  onElementAttachmentsChange(attachments: BrowserElementAttachment[]): void;
  /** Rich segments committed locally; plain text / cursor may be unchanged. */
  onSegmentsCommit?(): void;
  onKeyDown?(e: KeyboardEvent<HTMLDivElement>): void;
  onPaste?(e: ClipboardEvent<HTMLDivElement>): void;
  /** UTF-16 offset in plain composer text (`segmentsToPlainText`), for @-file suggestions. */
  onSelectionChange?(selectionStart: number | null): void;
  /** Host-injected extra Lexical plugins (e.g. Desktop's Edit-menu command bridge). */
  extraPlugins?: ReactNode;
  /** Compact single-line geometry for pill-mode composers; switches without remounting the editor. */
  compactSingleLine?: boolean;
  /** Reports the underlying ContentEditable DOM node for layout measurement. */
  onContentEditableElementChange?(element: HTMLDivElement | null): void;
};

type ComposerLexicalInputCoreProps = Props & {
  editorRef: React.RefObject<LexicalEditor | null>;
  skipEditorSyncRef: React.RefObject<boolean>;
  mountHydratedRef: React.RefObject<boolean>;
};

const ComposerLexicalInputCore = forwardRef<ComposerRichInputHandle, ComposerLexicalInputCoreProps>(
  function ComposerLexicalInputCore(props, ref) {
    const {
      segments: controlledSegments,
      onSegmentsChange,
      elementAttachments,
      placeholder,
      suggestionListId,
      suggestionMenu,
      readOnly,
      className,
      onElementAttachmentsChange,
      onSegmentsCommit,
      onKeyDown,
      onPaste,
      onSelectionChange,
      extraPlugins,
      compactSingleLine = false,
      onContentEditableElementChange,
      editorRef,
      skipEditorSyncRef,
      mountHydratedRef,
    } = props;

    const [editor] = useLexicalComposerContext();
    const contentEditableRef = useRef<HTMLDivElement>(null);
    const isComposingRef = useRef(false);
    const [isComposing, setIsComposing] = useState(false);

    useLayoutEffect(() => {
      onContentEditableElementChange?.(contentEditableRef.current);
      return () => {
        onContentEditableElementChange?.(null);
      };
    }, [onContentEditableElementChange]);

    useEffect(() => {
      editor.setEditable(!readOnly);
    }, [editor, readOnly]);

    const sync = useComposerSegmentSync({
      editor,
      controlledSegments,
      skipEditorSyncRef,
      isComposingRef,
      onSegmentsChange,
      onElementAttachmentsChange,
      onSegmentsCommit,
      onSelectionChange,
    });

    useComposerRichInputHandle({
      ref,
      editor,
      contentEditableRef,
      sync,
    });

    useComposerKeyDownCommand({
      editor,
      segmentsRef: sync.segmentsRef,
      commitSegments: sync.commitSegments,
    });

    const handleKeyDown = useCallback(
      (e: KeyboardEvent<HTMLDivElement>) => {
        onKeyDown?.(e);
      },
      [onKeyDown],
    );

    const handleKeyUp = useCallback(
      (e: KeyboardEvent<HTMLDivElement>) => {
        if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
          sync.restoreNormalizedCaret();
        }
      },
      [sync.restoreNormalizedCaret],
    );

    const handleCompositionStart = useCallback(() => {
      isComposingRef.current = true;
      setIsComposing(true);
    }, []);

    const handleCompositionEnd = useCallback(() => {
      isComposingRef.current = false;
      setIsComposing(false);
      sync.handleEditorChange(editor);
      sync.reportSelectionChange();
    }, [editor, sync.handleEditorChange, sync.reportSelectionChange]);

    const uiDir = useDirection();
    const isEmpty =
      !isComposing &&
      !elementAttachments?.length &&
      sync.segments.every((segment) => segment.kind === "text" && !segment.value);

    // Empty `<p dir="auto">` resolves to LTR per the HTML spec even inside `<html dir="rtl">`.
    // Pin root direction to `"rtl"` while empty under an RTL UI so the caret aligns
    // with the RTL placeholder, then clear back to `null` (`dir="auto"`) once text is entered.
    const preferRtlRootDirection = uiDir === "rtl" && isEmpty;
    useEffect(() => {
      const nextDir = preferRtlRootDirection ? "rtl" : null;
      let needsUpdate = false;
      editor.getEditorState().read(() => {
        if ($getRoot().getDirection() !== nextDir) {
          needsUpdate = true;
        }
      });
      if (!needsUpdate) {
        return;
      }
      skipEditorSyncRef.current = true;
      try {
        editor.update(
          () => {
            $getRoot().setDirection(nextDir);
          },
          {
            discrete: true,
            tag: [...composerHostSyncTagsForEditor(editor), "history-merge"],
          },
        );
      } finally {
        skipEditorSyncRef.current = false;
      }
    }, [editor, preferRtlRootDirection, skipEditorSyncRef]);

    const showDefaultPlaceholder = isEmpty && Boolean(placeholder);
    const placeholderClass = compactSingleLine
      ? COMPOSER_PLACEHOLDER_COMPACT_CLASS
      : COMPOSER_PLACEHOLDER_CLASS;

    return (
      <div className="relative">
        {showDefaultPlaceholder ? (
          <span
            aria-hidden
            className={cn(placeholderClass, compactSingleLine ? "start-1" : "start-3")}
          >
            {placeholder}
          </span>
        ) : null}
        <RichTextPlugin
          contentEditable={
            <ContentEditable
              ref={contentEditableRef}
              aria-multiline="true"
              aria-autocomplete="list"
              aria-controls={suggestionListId}
              aria-activedescendant={
                suggestionListId && suggestionMenu && suggestionMenu.selectedIndex >= 0
                  ? `${suggestionListId}-${suggestionMenu.selectedIndex}`
                  : undefined
              }
              aria-label={placeholder}
              onCompositionStart={handleCompositionStart}
              onCompositionEnd={handleCompositionEnd}
              onKeyDownCapture={(event) => {
                // Lexical's native Escape handler blurs the editor before React's bubble phase.
                if (!suggestionMenu || event.defaultPrevented) return;
                handleSuggestionKeyDown(event, suggestionMenu);
                if (event.defaultPrevented) event.stopPropagation();
              }}
              onKeyDown={handleKeyDown}
              onKeyUp={handleKeyUp}
              className={cn(
                "spirit-scroll block max-h-[12rem] w-full overflow-y-auto overscroll-y-contain rounded-none border-0 bg-transparent text-sm leading-relaxed outline-none",
                compactSingleLine
                  ? "min-h-7 py-[2.5px] pe-1.5 ps-1"
                  : "min-h-[3rem] px-3 pt-2.5 pb-1.5 md:min-h-[3.5rem]",
                "whitespace-pre-wrap break-words",
                className,
              )}
            />
          }
          placeholder={null}
          ErrorBoundary={LexicalErrorBoundary}
        />
        <HistoryPlugin />
        {extraPlugins}
        <ComposerNoInlineFormatPlugin />
        <ComposerOnChangePlugin
          skipEditorSyncRef={skipEditorSyncRef}
          isComposingRef={isComposingRef}
          onEditorChange={sync.handleEditorChange}
          reportSelectionChange={onSelectionChange ? sync.reportSelectionChange : undefined}
        />
        <ComposerSegmentsHydratePlugin
          editorRef={editorRef}
          segmentsRef={sync.segmentsRef}
          skipEditorSyncRef={skipEditorSyncRef}
          mountHydratedRef={mountHydratedRef}
        />
        <ComposerCommandsPlugin
          getInsertionCaret={sync.getInsertionCaret}
          segmentsRef={sync.segmentsRef}
          commitSegments={sync.commitSegments}
        />
        <ComposerClipboardPlugin onPaste={onPaste} />
      </div>
    );
  },
);

export const ComposerRichInput = forwardRef<ComposerRichInputHandle, Props>(
  function ComposerRichInput(props, ref) {
    const { readOnly } = props;

    const editorRef = useRef<LexicalEditor | null>(null);
    const skipEditorSyncRef = useRef(false);
    const mountHydratedRef = useRef(false);

    const initialConfig = useMemo(
      () => ({
        namespace: "spirit-composer",
        nodes: [...COMPOSER_LEXICAL_NODES],
        editable: !readOnly,
        onError(error: Error) {
          throw error;
        },
      }),
      [readOnly],
    );

    return (
      <LexicalComposer initialConfig={initialConfig}>
        <ComposerLexicalInputCore
          ref={ref}
          {...props}
          editorRef={editorRef}
          skipEditorSyncRef={skipEditorSyncRef}
          mountHydratedRef={mountHydratedRef}
        />
      </LexicalComposer>
    );
  },
);
