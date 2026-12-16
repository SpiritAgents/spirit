import {
  useCallback,
  useEffect,
  useEffectEvent,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type Ref,
} from "react";

import "monaco-editor/esm/vs/editor/editor.main.js";
import * as monaco from "monaco-editor/esm/vs/editor/editor.api";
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

const MAX_PENDING_ECHO_TEXTS = 64;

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
  ref?: Ref<WorkspaceMonacoEditorHandle>;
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

export function WorkspaceMonacoEditor({
  ref,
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
}: WorkspaceMonacoEditorProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const editorRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
  const [activeEditor, setActiveEditor] = useState<monaco.editor.IStandaloneCodeEditor | null>(
    null,
  );
  const baselineRef = useRef(baselineText ?? initialText);
  const lastExternalInitialTextRef = useRef(initialText);
  const pendingEchoTextsRef = useRef<string[]>([]);
  const isSyncingExternalValueRef = useRef(false);

  useLayoutEffect(() => {
    if (baselineText !== undefined) {
      baselineRef.current = baselineText;
    }
  }, [baselineText]);

  useMonacoCodeCompletion({
    editor: activeEditor,
    relativePath,
    enabled: codeCompletionEnabled,
    readOnly,
    baselineText: baselineText ?? initialText,
  });

  const runSave = useCallback(async () => {
    const editor = editorRef.current;
    if (!editor) {
      return;
    }
    const value = editor.getValue();
    try {
      await onSave(value);
      baselineRef.current = value;
      pendingEchoTextsRef.current.push(value);
      if (pendingEchoTextsRef.current.length > MAX_PENDING_ECHO_TEXTS) {
        pendingEchoTextsRef.current.shift();
      }
      onTextChange?.(value);
      onDirtyChange?.(editor.getValue() !== value);
    } catch {
      /* Error is surfaced by the upper layer; do not update the baseline */
    }
  }, [onDirtyChange, onSave, onTextChange]);

  useImperativeHandle(
    ref,
    () => ({
      save: () => runSave(),
      getEditor: () => editorRef.current,
    }),
    [runSave],
  );

  const readLatestEditorProps = useEffectEvent(() => ({
    initialText,
    baselineText,
    readOnly,
  }));

  const handleEditorReady = useEffectEvent((editor: monaco.editor.IStandaloneCodeEditor | null) => {
    onEditorReady?.(editor);
  });

  const handleRevealConsumed = useEffectEvent(() => {
    onRevealConsumed?.();
  });

  const handleDirtyChange = useEffectEvent((dirty: boolean) => {
    onDirtyChange?.(dirty);
  });

  const handleModelContentChange = useEffectEvent((value: string) => {
    if (onTextChange) {
      pendingEchoTextsRef.current.push(value);
      if (pendingEchoTextsRef.current.length > MAX_PENDING_ECHO_TEXTS) {
        pendingEchoTextsRef.current.shift();
      }
      onTextChange(value);
    }
    onDirtyChange?.(value !== baselineRef.current);
  });

  const triggerSave = useEffectEvent(() => {
    void runSave();
  });

  useEffect(() => {
    if (
      !activeEditor ||
      activeEditor !== editorRef.current ||
      activeEditor.getModel() === null ||
      searchMatchRanges.length === 0
    ) {
      return;
    }
    const decorations = activeEditor.createDecorationsCollection(
      searchMatchRanges.map((range) => ({
        range: new monaco.Range(range.line, range.startColumn, range.line, range.endColumn),
        options: {
          className: "spirit-monaco-search-match",
        },
      })),
    );
    return () => {
      if (activeEditor.getModel() !== null) {
        decorations.clear();
      }
    };
  }, [activeEditor, searchMatchRanges]);

  useEffect(() => {
    if (
      !activeEditor ||
      activeEditor !== editorRef.current ||
      activeEditor.getModel() === null ||
      !revealLocation ||
      revealLocation.line < 1
    ) {
      return;
    }
    const column = Math.max(1, revealLocation.column ?? 1);
    activeEditor.setPosition({ lineNumber: revealLocation.line, column });
    activeEditor.revealLineInCenter(revealLocation.line);
    activeEditor.focus();
    handleRevealConsumed();
  }, [activeEditor, revealLocation]);

  useEffect(() => {
    if (!activeEditor || activeEditor !== editorRef.current || activeEditor.getModel() === null) {
      return;
    }
    activeEditor.updateOptions({ readOnly });
  }, [activeEditor, readOnly]);

  useEffect(() => {
    if (!activeEditor || activeEditor !== editorRef.current || activeEditor.getModel() === null) {
      return;
    }
    const echoIndex = pendingEchoTextsRef.current.indexOf(initialText);
    if (echoIndex !== -1) {
      pendingEchoTextsRef.current.splice(0, echoIndex + 1);
      lastExternalInitialTextRef.current = initialText;
      return;
    }
    if (initialText === lastExternalInitialTextRef.current) {
      return;
    }
    lastExternalInitialTextRef.current = initialText;
    pendingEchoTextsRef.current = [];
    const { baselineText: latestBaselineText } = readLatestEditorProps();
    const nextBaseline = latestBaselineText ?? initialText;
    baselineRef.current = nextBaseline;
    if (activeEditor.getValue() !== initialText) {
      isSyncingExternalValueRef.current = true;
      try {
        activeEditor.setValue(initialText);
      } finally {
        isSyncingExternalValueRef.current = false;
      }
    }
    handleDirtyChange(initialText !== nextBaseline);
    notifyEditCommandTargetsChanged();
  }, [activeEditor, initialText]);

  useEffect(() => {
    ensureMonacoWorkers();
    const root = containerRef.current;
    if (!root) {
      return;
    }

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
      const {
        initialText: latestInitialText,
        baselineText: latestBaselineText,
        readOnly: latestReadOnly,
      } = readLatestEditorProps();
      baselineRef.current = latestBaselineText ?? latestInitialText;
      lastExternalInitialTextRef.current = latestInitialText;
      pendingEchoTextsRef.current = [];
      editor = monaco.editor.create(containerRef.current, {
        value: latestInitialText,
        language: monacoLanguageId(relativePath),
        readOnly: latestReadOnly,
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
      handleEditorReady(editor);

      dirtyDisposable = editor.onDidChangeModelContent(() => {
        if (isSyncingExternalValueRef.current) {
          return;
        }
        const value = editor!.getValue();
        handleModelContentChange(value);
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

      editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => {
        if (!editor!.getOption(monaco.editor.EditorOption.readOnly)) {
          triggerSave();
        }
      });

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
      handleEditorReady(null);
      editor?.dispose();
      editorRef.current = null;
      setActiveEditor(null);
    };
  }, [relativePath]);

  return <div ref={containerRef} className="h-full min-h-0 w-full min-w-0" />;
}
