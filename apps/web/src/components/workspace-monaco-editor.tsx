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
import {
  notifyEditCommandTargetsChanged,
  readEditClipboardText,
  registerEditCommandTarget,
  writeEditClipboardText,
} from "@/lib/edit-command-targets";
import { readMonacoSelectionText } from "@/hooks/use-monaco-selection-action-menu";

const MAX_PENDING_ECHO_TEXTS = 16;
const MAX_CACHED_MODELS = 16;

function pushPendingEchoText(queue: string[], text: string): void {
  queue.push(text);
  if (queue.length > MAX_PENDING_ECHO_TEXTS) {
    queue.shift();
  }
}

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

type CachedModelEntry = {
  key: string;
  model: monaco.editor.ITextModel;
  language: string;
  viewState: monaco.editor.ICodeEditorViewState | null;
  baselineText: string;
  baselineVersionId: number;
  lastExternalInitialText: string;
  pendingEchoTexts: string[];
};

function computeModelDirty(entry: CachedModelEntry): boolean {
  const altVersion = entry.model.getAlternativeVersionId();
  if (entry.baselineVersionId !== -1 && altVersion === entry.baselineVersionId) {
    return false;
  }
  if (entry.model.getValueLength() !== entry.baselineText.length) {
    return true;
  }
  const isClean = entry.model.getValue() === entry.baselineText;
  if (isClean) {
    entry.baselineVersionId = altVersion;
  }
  return !isClean;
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
  /** Stable cache key for the underlying Monaco ITextModel; defaults to `relativePath`. */
  modelKey?: string;
  /** When false, keeps the live editor mounted without swapping models or revealing locations. */
  active?: boolean;
  relativePath: string;
  initialText: string;
  baselineText?: string;
  onSave: (text: string) => Promise<void>;
  onDirtyChange?: (dirty: boolean) => void;
  onTextChange?: (text: string) => void;
  onEditorReady?: (editor: monaco.editor.IStandaloneCodeEditor | null) => void;
  revealLocation?: EditorFileRevealLocation | null;
  onRevealConsumed?: () => void;
  searchMatchRanges?: readonly WorkspaceMonacoSearchMatchRange[];
};

export function WorkspaceMonacoEditor({
  ref,
  modelKey,
  active = true,
  relativePath,
  initialText,
  baselineText,
  onSave,
  onDirtyChange,
  onTextChange,
  onEditorReady,
  revealLocation = null,
  onRevealConsumed,
  searchMatchRanges = [],
}: WorkspaceMonacoEditorProps) {
  const effectiveModelKey = modelKey ?? relativePath;
  const containerRef = useRef<HTMLDivElement>(null);
  const editorRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
  const [activeEditor, setActiveEditor] = useState<monaco.editor.IStandaloneCodeEditor | null>(
    null,
  );
  const [mountedModelKey, setMountedModelKey] = useState<string | null>(null);
  const modelCacheRef = useRef<Map<string, CachedModelEntry>>(new Map());
  const activeModelKeyRef = useRef<string | null>(null);
  const activeRef = useRef(active);
  const wasInactiveRef = useRef(!active);
  const isSyncingExternalValueRef = useRef(false);

  const getActiveEntry = useCallback((): CachedModelEntry | null => {
    const key = activeModelKeyRef.current;
    if (key === null) {
      return null;
    }
    const entry = modelCacheRef.current.get(key);
    if (!entry || entry.model.isDisposed()) {
      return null;
    }
    return entry;
  }, []);

  useLayoutEffect(() => {
    activeRef.current = active;
    if (active && baselineText !== undefined && activeModelKeyRef.current === effectiveModelKey) {
      const entry = modelCacheRef.current.get(effectiveModelKey);
      if (entry && !entry.model.isDisposed() && entry.baselineText !== baselineText) {
        entry.baselineText = baselineText;
        entry.baselineVersionId = -1;
      }
    }
  }, [active, baselineText, effectiveModelKey]);

  // Reopening a file can reuse the same cached model, including its key.
  const saveModelRef = useRef<{ key: string } | null>(null);
  useLayoutEffect(() => {
    saveModelRef.current = { key: effectiveModelKey };
    return () => {
      saveModelRef.current = null;
    };
  }, [effectiveModelKey]);

  const runSave = useCallback(async () => {
    const editor = editorRef.current;
    const entry = getActiveEntry();
    const target = saveModelRef.current;
    if (!editor || !entry || target?.key !== entry.key) {
      return;
    }
    const savedAltVersion = entry.model.getAlternativeVersionId();
    const value = entry.model.getValue();
    try {
      await onSave(value);
      if (saveModelRef.current !== target || entry.model.isDisposed()) {
        return;
      }
      entry.baselineText = value;
      entry.baselineVersionId = savedAltVersion;
      // Buffers without live text callbacks still receive the saved snapshot from the parent.
      const dirty = computeModelDirty(entry);
      if (!onTextChange || !dirty) {
        pushPendingEchoText(entry.pendingEchoTexts, value);
      }
      if (activeModelKeyRef.current === entry.key && activeRef.current) {
        if (!dirty) {
          onTextChange?.(value);
        }
        onDirtyChange?.(dirty);
      }
    } catch {
      /* Error is surfaced by the upper layer; do not update the baseline */
    }
  }, [getActiveEntry, onDirtyChange, onSave, onTextChange]);

  useImperativeHandle(
    ref,
    () => ({
      save: () => runSave(),
      getEditor: () => editorRef.current,
    }),
    [runSave],
  );

  const readLatestEditorProps = useEffectEvent(() => ({
    active,
    effectiveModelKey,
    relativePath,
    initialText,
    baselineText,
    revealLocation,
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

  const handleModelContentChange = useEffectEvent((entry: CachedModelEntry) => {
    if (onTextChange) {
      const value = entry.model.getValue();
      pushPendingEchoText(entry.pendingEchoTexts, value);
      onTextChange(value);
      const isClean = value === entry.baselineText;
      if (isClean) {
        entry.baselineVersionId = entry.model.getAlternativeVersionId();
      }
      onDirtyChange?.(!isClean);
      return;
    }
    onDirtyChange?.(computeModelDirty(entry));
  });

  const triggerSave = useEffectEvent(() => {
    void runSave();
  });

  const touchModelCacheEntry = useCallback((key: string, entry: CachedModelEntry) => {
    const cache = modelCacheRef.current;
    cache.delete(key);
    cache.set(key, entry);
  }, []);

  const evictStaleCachedModels = useCallback((keepKey: string) => {
    const cache = modelCacheRef.current;
    for (const [key, entry] of cache) {
      if (cache.size <= MAX_CACHED_MODELS) {
        break;
      }
      if (key === keepKey) {
        continue;
      }
      cache.delete(key);
      if (!entry.model.isDisposed()) {
        entry.model.dispose();
      }
    }
  }, []);

  const getOrCreateModelEntry = useCallback(
    (
      key: string,
      pathForLanguage: string,
      text: string,
      baseline: string | undefined,
    ): { entry: CachedModelEntry; reused: boolean } => {
      const nextLang = monacoLanguageId(pathForLanguage);
      const nextBaseline = baseline ?? text;
      const existing = modelCacheRef.current.get(key);
      if (existing && !existing.model.isDisposed()) {
        touchModelCacheEntry(key, existing);
        if (existing.language !== nextLang) {
          monaco.editor.setModelLanguage(existing.model, nextLang);
          existing.language = nextLang;
        }
        existing.baselineText = nextBaseline;
        if (existing.model.getValueLength() !== text.length || existing.model.getValue() !== text) {
          isSyncingExternalValueRef.current = true;
          try {
            existing.model.setValue(text);
          } finally {
            isSyncingExternalValueRef.current = false;
          }
        }
        existing.baselineVersionId =
          text === nextBaseline ? existing.model.getAlternativeVersionId() : -1;
        existing.lastExternalInitialText = text;
        existing.pendingEchoTexts = [];
        return { entry: existing, reused: true };
      }

      const model = monaco.editor.createModel(text, nextLang);
      const created: CachedModelEntry = {
        key,
        model,
        language: nextLang,
        viewState: null,
        baselineText: nextBaseline,
        baselineVersionId: text === nextBaseline ? model.getAlternativeVersionId() : -1,
        lastExternalInitialText: text,
        pendingEchoTexts: [],
      };
      touchModelCacheEntry(key, created);
      evictStaleCachedModels(key);
      return { entry: created, reused: false };
    },
    [evictStaleCachedModels, touchModelCacheEntry],
  );

  // Mount one Monaco editor instance for the component lifetime and swap ITextModels on file switch.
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

      const latest = readLatestEditorProps();
      let initialModel: monaco.editor.ITextModel | null = null;
      if (latest.active) {
        const { entry } = getOrCreateModelEntry(
          latest.effectiveModelKey,
          latest.relativePath,
          latest.initialText,
          latest.baselineText,
        );
        initialModel = entry.model;
        activeModelKeyRef.current = latest.effectiveModelKey;
        wasInactiveRef.current = false;
      } else {
        activeModelKeyRef.current = null;
        wasInactiveRef.current = true;
      }

      editor = monaco.editor.create(containerRef.current, {
        model: initialModel,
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
      });
      editorRef.current = editor;
      setActiveEditor(editor);
      setMountedModelKey(activeModelKeyRef.current);
      handleEditorReady(editor);

      dirtyDisposable = editor.onDidChangeModelContent(() => {
        if (isSyncingExternalValueRef.current || !activeRef.current) {
          return;
        }
        const currentKey = activeModelKeyRef.current;
        if (currentKey === null) {
          return;
        }
        const entry = modelCacheRef.current.get(currentKey);
        if (!entry || entry.model.isDisposed() || editor?.getModel() !== entry.model) {
          return;
        }
        handleModelContentChange(entry);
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
        hasTextFocus: () => activeRef.current && editor!.hasTextFocus(),
        query: () => {
          const model = editor!.getModel();
          const selection = editor!.getSelection();
          return {
            editable: activeRef.current && !editor!.getOption(monaco.editor.EditorOption.readOnly),
            canUndo: monacoModelCanUndo(model),
            canRedo: monacoModelCanRedo(model),
            hasSelection: Boolean(selection && !selection.isEmpty()),
          };
        },
        dispatch: (command) => {
          if (!activeRef.current) {
            return;
          }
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
        if (activeRef.current && !editor!.getOption(monaco.editor.EditorOption.readOnly)) {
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

    const modelCache = modelCacheRef.current;
    return () => {
      disposed = true;
      obs?.disconnect();
      dirtyDisposable?.dispose();
      for (const disposable of editCommandDisposables) {
        disposable.dispose();
      }
      unregisterEditCommand?.();
      handleEditorReady(null);
      if (editor) {
        try {
          editor.setModel(null);
        } catch {
          /* ignore if editor was already disposed */
        }
        editor.dispose();
      }
      for (const entry of modelCache.values()) {
        if (!entry.model.isDisposed()) {
          entry.model.dispose();
        }
      }
      modelCache.clear();
      activeModelKeyRef.current = null;
      editorRef.current = null;
      setActiveEditor(null);
      setMountedModelKey(null);
    };
  }, [getOrCreateModelEntry]);

  // Swap/cache ITextModel and preserve view state across file switches or hide/show transitions.
  useEffect(() => {
    if (!activeEditor || activeEditor !== editorRef.current) {
      return;
    }
    if (!active) {
      const currentEntry = getActiveEntry();
      if (currentEntry) {
        currentEntry.viewState = activeEditor.saveViewState();
      }
      if (activeModelKeyRef.current !== null && activeModelKeyRef.current !== effectiveModelKey) {
        activeModelKeyRef.current = null;
      }
      wasInactiveRef.current = true;
      return;
    }

    const latest = readLatestEditorProps();
    const prevKey = activeModelKeyRef.current;
    const becameVisible = wasInactiveRef.current;
    wasInactiveRef.current = false;

    if (prevKey === effectiveModelKey) {
      const currentEntry = modelCacheRef.current.get(effectiveModelKey);
      if (currentEntry && !currentEntry.model.isDisposed()) {
        const nextLang = monacoLanguageId(relativePath);
        if (currentEntry.language !== nextLang) {
          monaco.editor.setModelLanguage(currentEntry.model, nextLang);
          currentEntry.language = nextLang;
        }
        if (becameVisible) {
          activeEditor.layout?.();
        }
        setMountedModelKey(effectiveModelKey);
        return;
      }
    }

    if (prevKey !== null) {
      const prevEntry = modelCacheRef.current.get(prevKey);
      if (prevEntry && !prevEntry.model.isDisposed()) {
        prevEntry.viewState = activeEditor.saveViewState();
      }
    }

    const { entry, reused } = getOrCreateModelEntry(
      effectiveModelKey,
      relativePath,
      latest.initialText,
      latest.baselineText,
    );
    activeModelKeyRef.current = effectiveModelKey;
    activeEditor.setModel(entry.model);
    if (reused && entry.viewState && !latest.revealLocation) {
      activeEditor.restoreViewState(entry.viewState);
    }
    if (becameVisible) {
      activeEditor.layout?.();
    }
    setMountedModelKey(effectiveModelKey);
    handleDirtyChange(latest.initialText !== entry.baselineText);
    notifyEditCommandTargetsChanged();
  }, [
    active,
    activeEditor,
    effectiveModelKey,
    getActiveEntry,
    getOrCreateModelEntry,
    relativePath,
  ]);

  // Sync external initialText updates (reloads from disk) while suppressing local echoes.
  useEffect(() => {
    if (
      !active ||
      !activeEditor ||
      activeEditor !== editorRef.current ||
      activeModelKeyRef.current !== effectiveModelKey
    ) {
      return;
    }
    const entry = modelCacheRef.current.get(effectiveModelKey);
    if (!entry || entry.model.isDisposed() || activeEditor.getModel() !== entry.model) {
      return;
    }
    const echoIndex = entry.pendingEchoTexts.indexOf(initialText);
    if (echoIndex !== -1) {
      entry.pendingEchoTexts.splice(0, echoIndex + 1);
      entry.lastExternalInitialText = initialText;
      return;
    }
    if (initialText === entry.lastExternalInitialText) {
      return;
    }
    entry.lastExternalInitialText = initialText;
    entry.pendingEchoTexts = [];
    const { baselineText: latestBaselineText } = readLatestEditorProps();
    const nextBaseline = latestBaselineText ?? initialText;
    entry.baselineText = nextBaseline;
    if (
      entry.model.getValueLength() !== initialText.length ||
      entry.model.getValue() !== initialText
    ) {
      isSyncingExternalValueRef.current = true;
      try {
        entry.model.setValue(initialText);
      } finally {
        isSyncingExternalValueRef.current = false;
      }
    }
    entry.baselineVersionId =
      initialText === nextBaseline ? entry.model.getAlternativeVersionId() : -1;
    handleDirtyChange(initialText !== nextBaseline);
    notifyEditCommandTargetsChanged();
  }, [active, activeEditor, effectiveModelKey, initialText]);

  useEffect(() => {
    if (
      !active ||
      !activeEditor ||
      activeEditor !== editorRef.current ||
      mountedModelKey !== effectiveModelKey ||
      activeModelKeyRef.current !== effectiveModelKey ||
      searchMatchRanges.length === 0
    ) {
      return;
    }
    const boundModel = activeEditor.getModel();
    const decorations = activeEditor.createDecorationsCollection(
      searchMatchRanges.map((range) => ({
        range: new monaco.Range(range.line, range.startColumn, range.line, range.endColumn),
        options: {
          className: "spirit-monaco-search-match",
        },
      })),
    );
    return () => {
      if (boundModel && !boundModel.isDisposed()) {
        decorations.clear();
      }
    };
  }, [active, activeEditor, effectiveModelKey, mountedModelKey, searchMatchRanges]);

  useEffect(() => {
    if (
      !active ||
      !activeEditor ||
      activeEditor !== editorRef.current ||
      mountedModelKey !== effectiveModelKey ||
      activeModelKeyRef.current !== effectiveModelKey ||
      !revealLocation ||
      revealLocation.line < 1
    ) {
      return;
    }
    const model = activeEditor.getModel();
    if (!model) return;
    const lineNumber = Math.min(revealLocation.line, model.getLineCount());
    if (revealLocation.endLine !== undefined) {
      const endLineNumber = Math.max(
        lineNumber,
        Math.min(revealLocation.endLine, model.getLineCount()),
      );
      const range = {
        startLineNumber: lineNumber,
        startColumn: 1,
        endLineNumber,
        endColumn: model.getLineMaxColumn(endLineNumber),
      };
      activeEditor.setSelection(range);
      activeEditor.revealRangeInCenter(range);
    } else {
      activeEditor.setPosition({ lineNumber, column: Math.max(1, revealLocation.column ?? 1) });
      activeEditor.revealLineInCenter(lineNumber);
    }
    activeEditor.focus();
    handleRevealConsumed();
  }, [active, activeEditor, effectiveModelKey, mountedModelKey, revealLocation]);

  return <div ref={containerRef} className="h-full min-h-0 w-full min-w-0" />;
}
