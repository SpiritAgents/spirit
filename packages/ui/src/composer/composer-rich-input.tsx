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
import type { DesktopAgentMode } from "./agent-mode.js";
import type { BrowserElementAttachment } from "./browser-element-attachment.js";
import {
  composerShowsAgentModeChipPlaceholder,
  composerShowsPlaceholder,
} from "./composer-agent-mode-policy.js";
import type { RichSegment } from "./composer-segment-model.js";
import { ComposerChipLabelsProvider } from "./lexical/chip-labels-context.js";
import { COMPOSER_LEXICAL_NODES } from "./lexical/composer-lexical-config.js";
import { composerHostSyncTagsForEditor } from "./lexical/host-sync.js";
import { AgentModeChipPlugin } from "./lexical/plugins/agent-mode-chip-plugin.js";
import { ComposerClipboardPlugin } from "./lexical/plugins/composer-clipboard-plugin.js";
import { ComposerCommandsPlugin } from "./lexical/plugins/composer-commands-plugin.js";
import { ComposerNoInlineFormatPlugin } from "./lexical/plugins/composer-no-inline-format-plugin.js";
import { ComposerOnChangePlugin } from "./lexical/plugins/composer-on-change-plugin.js";
import { ComposerSegmentsHydratePlugin } from "./lexical/plugins/composer-segments-hydrate-plugin.js";
import { LoopChipPlugin } from "./lexical/plugins/loop-chip-plugin.js";
import { SlashSelectionPlugin } from "./lexical/plugins/slash-selection-plugin.js";
import { useAgentModeChipPlaceholderInsetStart } from "./use-agent-mode-chip-placeholder.js";
import { useComposerKeyDownCommand } from "./use-composer-keydown-command.js";
import {
  useComposerRichInputHandle,
  type ComposerRichInputHandle,
  type InsertAgentModeChipOptions,
  type InsertLoopChipOptions,
  type InsertSkillChipOptions,
} from "./use-composer-rich-input-handle.js";
import { useComposerSegmentSync } from "./use-composer-segment-sync.js";

export type { ActiveWorkspaceFileReferenceQuery, RichSegment } from "./composer-segment-model.js";
export {
  segmentsToAttachments,
  segmentsToMessageText,
  segmentsToPlainText,
} from "./composer-segment-model.js";
export type {
  ComposerRichInputHandle,
  InsertAgentModeChipOptions,
  InsertLoopChipOptions,
  InsertSkillChipOptions,
};

/* Placeholder uses the hint-level `--foreground-subtle`, one step below the functional
   ghost controls (model / workspace / branch) at full `--muted-foreground`. */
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
  agentModeChipPlaceholder?: string;
  readOnly?: boolean;
  className?: string;
  loopEnabled?: boolean;
  loopChipLabel?: string;
  agentMode?: DesktopAgentMode;
  planChipLabel?: string;
  workspacePlanChipLabel?: string;
  askChipLabel?: string;
  onElementAttachmentsChange(attachments: BrowserElementAttachment[]): void;
  /** Rich segments committed locally; plain text / cursor may be unchanged. */
  onSegmentsCommit?(): void;
  onLoopEnabledChange?(enabled: boolean): void;
  onAgentModeChange?(mode: DesktopAgentMode): void;
  onKeyDown?(e: KeyboardEvent<HTMLDivElement>): void;
  onPaste?(e: ClipboardEvent<HTMLDivElement>): void;
  /** UTF-16 offset in plain composer text (`segmentsToPlainText`), for @-file suggestions. */
  onSelectionChange?(selectionStart: number | null): void;
  /** Session-level: after the user Backspace-removes the Plan/Ask chip, poll must not re-pin it via the DOM. */
  agentModeChipDismissed?: boolean;
  onAgentModeChipDismissChange?(dismissed: boolean): void;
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
      agentModeChipPlaceholder,
      readOnly,
      className,
      loopEnabled = false,
      loopChipLabel: _loopChipLabel = "Loop",
      agentMode = "agent",
      planChipLabel: _planChipLabel = "Plan",
      askChipLabel: _askChipLabel = "Ask",
      onElementAttachmentsChange,
      onSegmentsCommit,
      onLoopEnabledChange,
      onAgentModeChange,
      onKeyDown,
      onPaste,
      onSelectionChange,
      agentModeChipDismissed = false,
      onAgentModeChipDismissChange,
      extraPlugins,
      compactSingleLine = false,
      onContentEditableElementChange,
      editorRef,
      skipEditorSyncRef,
      mountHydratedRef,
    } = props;

    const [editor] = useLexicalComposerContext();
    const contentEditableRef = useRef<HTMLDivElement>(null);
    const shellRef = useRef<HTMLDivElement>(null);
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
      loopEnabled,
      agentMode,
      agentModeChipDismissed,
      skipEditorSyncRef,
      isComposingRef,
      onSegmentsChange,
      onElementAttachmentsChange,
      onSegmentsCommit,
      onLoopEnabledChange,
      onAgentModeChange,
      onSelectionChange,
      onAgentModeChipDismissChange,
    });

    const { removeLoopChip, removeAgentModeChip } = useComposerRichInputHandle({
      ref,
      editor,
      contentEditableRef,
      sync,
    });

    useComposerKeyDownCommand({
      editor,
      segmentsRef: sync.segmentsRef,
      commitSegments: sync.commitSegments,
      removeLoopChip,
      removeAgentModeChip,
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
    }, [editor, sync.handleEditorChange]);

    const uiDir = useDirection();
    const isEmpty = composerShowsPlaceholder(sync.segments, {
      composing: isComposing,
      attachmentCount: elementAttachments?.length ?? 0,
    });

    const showAgentModeChipPlaceholder =
      composerShowsAgentModeChipPlaceholder(sync.segments, {
        composing: isComposing,
        attachmentCount: elementAttachments?.length ?? 0,
      }) && Boolean(agentModeChipPlaceholder);

    // Empty `<p dir="auto">` resolves to LTR per the HTML spec even inside `<html dir="rtl">`.
    // Pin root direction to `"rtl"` while empty or chip-only under an RTL UI so the caret aligns
    // with the RTL placeholder, then clear back to `null` (`dir="auto"`) once text is entered.
    const preferRtlRootDirection = uiDir === "rtl" && (isEmpty || showAgentModeChipPlaceholder);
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

    const effectiveChipPlaceholderInsetStart = useAgentModeChipPlaceholderInsetStart({
      editor,
      shellRef,
      contentEditableRef,
      segments: sync.segments,
      segmentsRef: sync.segmentsRef,
      showAgentModeChipPlaceholder,
    });

    const showDefaultPlaceholder = isEmpty && Boolean(placeholder);
    const placeholderClass = compactSingleLine
      ? COMPOSER_PLACEHOLDER_COMPACT_CLASS
      : COMPOSER_PLACEHOLDER_CLASS;

    return (
      <div ref={shellRef} className="relative">
        {showDefaultPlaceholder ? (
          <span
            aria-hidden
            className={cn(placeholderClass, compactSingleLine ? "start-1" : "start-3")}
          >
            {placeholder}
          </span>
        ) : null}
        {showAgentModeChipPlaceholder &&
        agentModeChipPlaceholder &&
        effectiveChipPlaceholderInsetStart !== null ? (
          <span
            aria-hidden
            className={placeholderClass}
            style={{ insetInlineStart: effectiveChipPlaceholderInsetStart }}
          >
            {agentModeChipPlaceholder}
          </span>
        ) : null}
        <RichTextPlugin
          contentEditable={
            <ContentEditable
              ref={contentEditableRef}
              aria-multiline="true"
              aria-label={placeholder}
              onCompositionStart={handleCompositionStart}
              onCompositionEnd={handleCompositionEnd}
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
          onEditorChange={sync.handleEditorChange}
        />
        <ComposerSegmentsHydratePlugin
          editorRef={editorRef}
          segmentsRef={sync.segmentsRef}
          skipEditorSyncRef={skipEditorSyncRef}
          mountHydratedRef={mountHydratedRef}
        />
        <AgentModeChipPlugin
          agentMode={agentMode}
          agentModeChipDismissed={agentModeChipDismissed}
          segmentsRef={sync.segmentsRef}
          skipEditorSyncRef={skipEditorSyncRef}
          onSegmentsNormalized={sync.handleSegmentsNormalized}
          onAgentModeChipDismissChange={onAgentModeChipDismissChange}
          onAgentModeChange={onAgentModeChange}
        />
        <LoopChipPlugin
          loopEnabled={loopEnabled}
          agentMode={agentMode}
          agentModeChipDismissed={agentModeChipDismissed}
          skipEditorSyncRef={skipEditorSyncRef}
          onSegmentsNormalized={sync.handleSegmentsNormalized}
          onLoopEnabledChange={onLoopEnabledChange}
        />
        <ComposerCommandsPlugin
          segmentsRef={sync.segmentsRef}
          commitSegments={sync.commitSegments}
        />
        <ComposerClipboardPlugin
          segmentsRef={sync.segmentsRef}
          commitSegments={sync.commitSegments}
          onPaste={onPaste}
        />
        <SlashSelectionPlugin
          contentEditableRef={contentEditableRef}
          reportSelectionChange={sync.reportSelectionChange}
          enabled={Boolean(onSelectionChange)}
        />
      </div>
    );
  },
);

export const ComposerRichInput = forwardRef<ComposerRichInputHandle, Props>(
  function ComposerRichInput(props, ref) {
    const {
      readOnly,
      loopChipLabel = "Loop",
      planChipLabel = "Plan",
      workspacePlanChipLabel = "Plan",
      askChipLabel = "Ask",
    } = props;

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
      <ComposerChipLabelsProvider
        labels={{
          planLabel: planChipLabel,
          workspacePlanLabel: workspacePlanChipLabel,
          askLabel: askChipLabel,
          loopLabel: loopChipLabel,
        }}
      >
        <LexicalComposer initialConfig={initialConfig}>
          <ComposerLexicalInputCore
            ref={ref}
            {...props}
            editorRef={editorRef}
            skipEditorSyncRef={skipEditorSyncRef}
            mountHydratedRef={mountHydratedRef}
          />
        </LexicalComposer>
      </ComposerChipLabelsProvider>
    );
  },
);
