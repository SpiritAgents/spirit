import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from "react";

import * as monaco from "monaco-editor";
import "monaco-editor/min/vs/editor/editor.main.css";
import "@/styles/monaco-editor-overrides.css";

import type { EditorFileRevealLocation } from "@/lib/workspace-editor-navigation";
import { ensureMonacoWorkers } from "@/lib/monaco-environment";
import { ensureMonacoShikiReady, isMonacoShikiReady } from "@/lib/monaco-shiki";
import { monacoLanguageId } from "@spiritagent/ui/rendering/monaco-language";
import { applySpiritMonacoEditorTheme, syncMonacoThemeFromDocument } from "@/lib/monaco-theme";
import { useMonacoCodeCompletion } from "@/hooks/use-monaco-code-completion";
import {
  notifyEditCommandTargetsChanged,
  readEditClipboardText,
  registerEditCommandTarget,
  writeEditClipboardText,
} from "@/lib/edit-command-targets";
import { readMonacoSelectionText } from "@/hooks/use-monaco-selection-action-menu";

// monaco.d.ts ITextModel omits canUndo/canRedo even though the runtime text model implements them.
type MonacoUndoModel = {
  canUndo?: () => boolean;
  canRedo?: () => boolean;
};

function monacoModelCanUndo(model: monaco.editor.ITextModel | null): boolean {
  return model != null && (model as MonacoUndoModel).canUndo?.() === true;
}

function monacoModelCanRedo(model: monaco.editor.ITextModel | null): boolean {
  return model != null && (model as MonacoUndoModel).canRedo?.() === true;
}

export type WorkspaceMonacoEditorHandle = {
  /** Writes the current buffer to disk; clears the dirty marker on success. */
  save: () => Promise<void>;
  getEditor: () => monaco.editor.IStandaloneCodeEditor | null;
};

export type WorkspaceMonacoSearchMatchRange = {
  line: number;
  startColumn: number;
  endColumn: number;
};

export type WorkspaceMonacoEditorProps = {
  relativePath: string;
  initialText: string;
  baselineText?: string;
  onSave: (text: string) => Promise<void>;
  onDirtyChange?: (dirty: boolean) => void;
  onTextChange?: (text: string) => void;
  readOnly?: boolean;
  codeCompletionEnabled?: boolean;
  onEditorReady?: (editor: monaco.editor.IStandaloneCodeEditor | null) => void;
  revealLocation?: EditorFileRevealLocation | null;
  onRevealConsumed?: () => void;
  searchMatchRanges?: readonly WorkspaceMonacoSearchMatchRange[];
};

export const WorkspaceMonacoEditor = forwardRef<
  WorkspaceMonacoEditorHandle,
  WorkspaceMonacoEditorProps
>(function WorkspaceMonacoEditor(
  {
    relativePath,
    initialText,
    baselineText,
    onSave,
    onDirtyChange,
    onTextChange,
    readOnly = false,
    codeCompletionEnabled = true,
    onEditorReady,
    revealLocation = null,
    onRevealConsumed,
    searchMatchRanges = [],
  },
  ref,
) {
  const containerRef = useRef<HTMLDivElement>(null);
  const editorRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
  const [activeEditor, setActiveEditor] = useState<monaco.editor.IStandaloneCodeEditor | null>(
    null,
  );
  const baselineRef = useRef(baselineText ?? initialText);
  const onSaveRef = useRef(onSave);
  const onDirtyChangeRef = useRef(onDirtyChange);
  const onTextChangeRef = useRef(onTextChange);
  const onEditorReadyRef = useRef(onEditorReady);
  const onRevealConsumedRef = useRef(onRevealConsumed);
  const revealLocationRef = useRef(revealLocation);
  const searchMatchRangesRef = useRef(searchMatchRanges);
  const searchDecorationsRef = useRef<monaco.editor.IEditorDecorationsCollection | null>(null);
  onSaveRef.current = onSave;
  onDirtyChangeRef.current = onDirtyChange;
  onTextChangeRef.current = onTextChange;
  onEditorReadyRef.current = onEditorReady;
  onRevealConsumedRef.current = onRevealConsumed;
  revealLocationRef.current = revealLocation;
  searchMatchRangesRef.current = searchMatchRanges;

  useMonacoCodeCompletion({
    editor: activeEditor,
    relativePath,
    enabled: codeCompletionEnabled,
    readOnly,
    baselineText: baselineText ?? initialText,
  });

  useEffect(() => {
    if (baselineText !== undefined) {
      baselineRef.current = baselineText;
    }
  }, [baselineText]);

  const applyRevealLocation = useCallback((editor: monaco.editor.IStandaloneCodeEditor) => {
    const reveal = revealLocationRef.current;
    if (!reveal || reveal.line < 1) {
      return;
    }
    const column = Math.max(1, reveal.column ?? 1);
    const position = { lineNumber: reveal.line, column };
    editor.setPosition(position);
    editor.revealLineInCenter(reveal.line);
    editor.focus();
    onRevealConsumedRef.current?.();
  }, []);

  const applySearchDecorations = useCallback((editor: monaco.editor.IStandaloneCodeEditor) => {
    const ranges = searchMatchRangesRef.current;
    searchDecorationsRef.current?.clear();
    if (ranges.length === 0) {
      searchDecorationsRef.current = null;
      return;
    }
    searchDecorationsRef.current = editor.createDecorationsCollection(
      ranges.map((range) => ({
        range: new monaco.Range(range.line, range.startColumn, range.line, range.endColumn),
        options: {
          className: "spirit-monaco-search-match",
        },
      })),
    );
  }, []);

  const runSave = useCallback(async () => {
    const editor = editorRef.current;
    if (!editor) {
      return;
    }
    const value = editor.getValue();
    try {
      await onSaveRef.current(value);
      baselineRef.current = value;
      onTextChangeRef.current?.(value);
      onDirtyChangeRef.current?.(false);
    } catch {
      /* Error is surfaced by the upper layer; do not update the baseline */
    }
  }, []);

  useImperativeHandle(
    ref,
    () => ({
      save: () => runSave(),
      getEditor: () => editorRef.current,
    }),
    [runSave],
  );

  useEffect(() => {
    const editor = editorRef.current;
    if (!editor) {
      return;
    }
    applySearchDecorations(editor);
  }, [applySearchDecorations, searchMatchRanges]);

  useEffect(() => {
    const editor = editorRef.current;
    if (!editor || !revealLocation) {
      return;
    }
    applyRevealLocation(editor);
  }, [applyRevealLocation, revealLocation]);

  useEffect(() => {
    const editor = editorRef.current;
    if (!editor || editor.getValue() === initialText) {
      return;
    }
    baselineRef.current = baselineText ?? initialText;
    editor.setValue(initialText);
    onDirtyChangeRef.current?.(false);
  }, [baselineText, initialText]);

  useEffect(() => {
    ensureMonacoWorkers();
    const root = containerRef.current;
    if (!root) {
      return;
    }

    const mountInitialText = initialText;

    let disposed = false;
    let obs: MutationObserver | null = null;
    let dirtyDisposable: monaco.IDisposable | null = null;
    let editor: monaco.editor.IStandaloneCodeEditor | null = null;
    const editCommandDisposables: monaco.IDisposable[] = [];
    let unregisterEditCommand: (() => void) | undefined;

    void (async () => {
      try {
        await ensureMonacoShikiReady();
      } catch {
        /* initMonacoShiki already logged the error; fall back to Monaco's built-in tokenizer + Shiki theme colors */
      }
      if (disposed || !containerRef.current) {
        return;
      }
      if (isMonacoShikiReady()) {
        syncMonacoThemeFromDocument();
      } else {
        applySpiritMonacoEditorTheme();
      }
      baselineRef.current = mountInitialText;
      editor = monaco.editor.create(containerRef.current, {
        value: mountInitialText,
        language: monacoLanguageId(relativePath),
        readOnly,
        minimap: { enabled: false },
        fontSize: 12,
        scrollBeyondLastLine: false,
        wordWrap: "off",
        automaticLayout: true,
        tabSize: 2,
        renderLineHighlight: "line",
        overviewRulerLanes: 0,
        hideCursorInOverviewRuler: true,
        scrollbar: { verticalScrollbarSize: 8, horizontalScrollbarSize: 8 },
        inlineSuggest: { enabled: true },
      });
      editorRef.current = editor;
      setActiveEditor(editor);
      onEditorReadyRef.current?.(editor);
      if (revealLocationRef.current) {
        applyRevealLocation(editor);
      }
      applySearchDecorations(editor);

      dirtyDisposable = editor.onDidChangeModelContent(() => {
        const value = editor!.getValue();
        onTextChangeRef.current?.(value);
        onDirtyChangeRef.current?.(value !== baselineRef.current);
        notifyEditCommandTargetsChanged();
      });
      editCommandDisposables.push(
        editor.onDidChangeCursorSelection(() => {
          notifyEditCommandTargetsChanged();
        }),
        editor.onDidFocusEditorText(() => {
          notifyEditCommandTargetsChanged();
        }),
        editor.onDidBlurEditorText(() => {
          notifyEditCommandTargetsChanged();
        }),
      );
      unregisterEditCommand = registerEditCommandTarget({
        kind: "monaco",
        root: containerRef.current ?? editor.getContainerDomNode(),
        hasTextFocus: () => editor!.hasTextFocus(),
        query: () => {
          const model = editor!.getModel();
          const selection = editor!.getSelection();
          return {
            editable: !editor!.getOption(monaco.editor.EditorOption.readOnly),
            canUndo: monacoModelCanUndo(model),
            canRedo: monacoModelCanRedo(model),
            hasSelection: Boolean(selection && !selection.isEmpty()),
          };
        },
        dispatch: (command) => {
          if (command === "undo") {
            editor!.trigger("menu", "undo", null);
            return;
          }
          if (command === "redo") {
            editor!.trigger("menu", "redo", null);
            return;
          }
          if (command === "selectAll") {
            void editor!.getAction("editor.action.selectAll")?.run();
            return;
          }
          const model = editor!.getModel();
          const selection = editor!.getSelection();
          if (!model || !selection) {
            return;
          }
          if (command === "copy" || command === "cut") {
            writeEditClipboardText(readMonacoSelectionText(editor!));
            if (command === "cut" && !editor!.getOption(monaco.editor.EditorOption.readOnly)) {
              editor!.executeEdits("edit-menu", [
                { range: selection, text: "", forceMoveMarkers: true },
              ]);
            }
            return;
          }
          if (command === "paste" && !editor!.getOption(monaco.editor.EditorOption.readOnly)) {
            editor!.executeEdits("edit-menu", [
              { range: selection, text: readEditClipboardText(), forceMoveMarkers: true },
            ]);
          }
        },
      });

      if (!readOnly) {
        editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => {
          void runSave();
        });
      }

      obs = new MutationObserver(() => {
        if (isMonacoShikiReady()) {
          syncMonacoThemeFromDocument();
        } else {
          applySpiritMonacoEditorTheme();
        }
      });
      obs.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    })();

    return () => {
      disposed = true;
      obs?.disconnect();
      dirtyDisposable?.dispose();
      for (const disposable of editCommandDisposables) {
        disposable.dispose();
      }
      unregisterEditCommand?.();
      searchDecorationsRef.current?.clear();
      searchDecorationsRef.current = null;
      onEditorReadyRef.current?.(null);
      editor?.dispose();
      editorRef.current = null;
      setActiveEditor(null);
    };
  }, [applyRevealLocation, applySearchDecorations, relativePath, readOnly, runSave]);

  return <div ref={containerRef} className="h-full min-h-0 w-full min-w-0" />;
});
