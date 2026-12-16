import { useEffect, useEffectEvent } from "react";

import {
  codeCompletionOperationToInlineItemAtCursor,
  type CodeCompletionOperation,
} from "@spiritagent/code-completion/monaco";
import {
  codeCompletionOperationToDeleteDiffPreviewAtCursor,
  type InlineDeleteDiffPreviewSpec,
} from "@spiritagent/code-completion/delete-diff-preview";
import * as monaco from "monaco-editor/esm/vs/editor/editor.api";

import { useHostApi } from "@/hooks/useHostApi";
import {
  applyDeletePreviewEdit,
  DeleteDiffPreviewWidget,
  deletePreviewDecoration,
} from "@/lib/monaco-code-completion-delete-preview";
import { monacoLanguageId } from "@spiritagent/ui/rendering/monaco-language";
import type { CodeCompletionOperationSnapshot } from "@spiritagent/api/types";

const COMPLETION_DEBOUNCE_MS = 600;
const JOURNAL_DEBOUNCE_MS = 500;
const CURSOR_AFTER_CONTENT_GRACE_MS = 50;
const DELETE_PREVIEW_CONTEXT_KEY = "spirit.codeCompletion.deletePreviewActive";
const DELETE_PREVIEW_ACCEPT_ACTION_ID = "spirit.codeCompletion.acceptDeletePreview";

const deletePreviewContextKeys = new WeakMap<
  monaco.editor.IStandaloneCodeEditor,
  monaco.editor.IContextKey<boolean>
>();

function getOrCreateDeletePreviewContextKey(
  editor: monaco.editor.IStandaloneCodeEditor,
): monaco.editor.IContextKey<boolean> {
  const existing = deletePreviewContextKeys.get(editor);
  if (existing) {
    return existing;
  }
  const created = editor.createContextKey<boolean>(DELETE_PREVIEW_CONTEXT_KEY, false);
  deletePreviewContextKeys.set(editor, created);
  return created;
}

type PendingFetch = {
  position: monaco.Position;
  model: monaco.editor.ITextModel;
};

type CompletionCache = {
  line: number;
  column: number;
  items: monaco.languages.InlineCompletion[];
};

type DeletePreviewState = {
  spec: InlineDeleteDiffPreviewSpec;
  decorations: monaco.editor.IEditorDecorationsCollection;
  widget: DeleteDiffPreviewWidget | null;
};

function positionsEqual(a: monaco.Position, b: monaco.Position): boolean {
  return a.lineNumber === b.lineNumber && a.column === b.column;
}

function isMonacoCanceled(error: unknown): boolean {
  if (error instanceof Error && error.name === "Canceled") {
    return true;
  }
  if (typeof error === "object" && error !== null && "name" in error) {
    return (error as { name?: string }).name === "Canceled";
  }
  return false;
}

function toInlineItem(
  operation: CodeCompletionOperationSnapshot,
  model: monaco.editor.ITextModel,
  position: monaco.Position,
): monaco.languages.InlineCompletion | undefined {
  const spec = codeCompletionOperationToInlineItemAtCursor(operation as CodeCompletionOperation, {
    lineText: model.getLineContent(position.lineNumber),
    cursorLine: position.lineNumber,
    cursorColumn: position.column,
  });
  if (!spec) {
    return undefined;
  }
  return {
    range: new monaco.Range(
      spec.startLineNumber,
      spec.startColumn,
      spec.endLineNumber,
      spec.endColumn,
    ),
    insertText: spec.insertText,
  };
}

export function useMonacoCodeCompletion(options: {
  editor: monaco.editor.IStandaloneCodeEditor | null;
  relativePath: string;
  enabled: boolean;
  readOnly: boolean;
  baselineText: string;
}): void {
  const { editor, relativePath, enabled, readOnly, baselineText } = options;
  const { api } = useHostApi();
  const readFileState = useEffectEvent(() => ({ relativePath, baselineText }));

  useEffect(() => {
    if (!editor || !api || readOnly || !enabled) {
      return;
    }

    // The editor arrives via React state, which lags its real lifecycle: the owning effect in
    // WorkspaceMonacoEditor disposes the instance synchronously while the state update that would
    // clear this prop only lands in a later render, so this effect can mount against an editor
    // that is already disposed. A disposed standalone editor detaches its model; skip it and wait
    // for the live instance instead of throwing inside a passive effect (which unmounts the tree).
    if (editor.getModel() === null) {
      return;
    }

    const languageId = monacoLanguageId(relativePath);
    const deletePreviewActiveKey = getOrCreateDeletePreviewContextKey(editor);
    deletePreviewActiveKey.set(false);

    let disposed = false;
    let cache: CompletionCache | null = null;
    let deletePreview: DeletePreviewState | null = null;
    let debounceTimer: ReturnType<typeof setTimeout> | undefined;
    let fetchToken = 0;
    let fetchInFlight = false;
    let pendingFetch: PendingFetch | null = null;
    let scheduledTarget: { line: number; column: number } | null = null;
    let lastContentChangeAt = 0;

    const clearInlineGhostCache = () => {
      cache = null;
    };

    const clearDeletePreview = () => {
      const state = deletePreview;
      deletePreview = null;
      if (editor.getModel() === null) {
        return;
      }
      if (state) {
        state.decorations.clear();
        if (state.widget) {
          editor.removeContentWidget(state.widget);
        }
      }
      deletePreviewActiveKey.set(false);
    };

    const clearAllPreviews = () => {
      clearInlineGhostCache();
      clearDeletePreview();
    };

    const showDeletePreview = (spec: InlineDeleteDiffPreviewSpec) => {
      if (disposed || editor.getModel() === null) {
        return;
      }
      clearAllPreviews();
      const decorations = editor.createDecorationsCollection([deletePreviewDecoration(spec)]);
      let widget: DeleteDiffPreviewWidget | null = null;
      if (spec.previewText.length > 0) {
        widget = new DeleteDiffPreviewWidget(editor, spec);
        editor.addContentWidget(widget);
      }
      deletePreview = { spec, decorations, widget };
      deletePreviewActiveKey.set(true);
    };

    const acceptDeletePreview = () => {
      const state = deletePreview;
      if (!state || disposed || editor.getModel() === null) {
        return;
      }
      applyDeletePreviewEdit(editor, state.spec);
      clearDeletePreview();
    };

    const acceptActionDisposable = editor.addAction({
      id: DELETE_PREVIEW_ACCEPT_ACTION_ID,
      label: "Accept Code Completion Delete Preview",
      precondition: DELETE_PREVIEW_CONTEXT_KEY,
      keybindings: [monaco.KeyCode.Tab],
      run: () => {
        acceptDeletePreview();
      },
    });

    const executeFetch = async (
      requestPosition: monaco.Position,
      model: monaco.editor.ITextModel,
    ) => {
      const currentToken = ++fetchToken;
      await api.abortCodeCompletion();
      if (disposed || currentToken !== fetchToken || editor.getModel() === null) {
        return;
      }

      try {
        const result = await api.requestCodeCompletion({
          relativePath,
          languageId,
          documentText: model.getValue(),
          cursorLine: requestPosition.lineNumber,
          cursorColumn: requestPosition.column,
        });

        if (disposed || currentToken !== fetchToken || editor.getModel() !== model) {
          return;
        }

        const editorPosition = editor.getPosition();
        if (!editorPosition || !positionsEqual(editorPosition, requestPosition)) {
          return;
        }

        const operation = result.operations[0];
        if (!operation) {
          clearAllPreviews();
          return;
        }

        if (operation.kind === "delete") {
          const deleteSpec = codeCompletionOperationToDeleteDiffPreviewAtCursor(
            operation as CodeCompletionOperation,
            {
              documentText: model.getValue(),
              cursorLine: requestPosition.lineNumber,
              cursorColumn: requestPosition.column,
            },
          );
          if (!deleteSpec) {
            clearAllPreviews();
            return;
          }
          showDeletePreview(deleteSpec);
          return;
        }

        clearDeletePreview();
        const item = toInlineItem(operation, model, requestPosition);
        if (!item) {
          clearInlineGhostCache();
          return;
        }

        cache = {
          line: requestPosition.lineNumber,
          column: requestPosition.column,
          items: [item],
        };
        editor.trigger(null, "editor.action.inlineSuggest.trigger", {});
      } catch (error) {
        if (!disposed && !isMonacoCanceled(error)) {
          console.warn("[code-completion] fetch failed:", error);
        }
      }
    };

    const drainFetchQueue = async () => {
      if (disposed || fetchInFlight) {
        return;
      }
      const pending = pendingFetch;
      if (!pending) {
        return;
      }
      pendingFetch = null;
      fetchInFlight = true;
      try {
        await executeFetch(pending.position, pending.model);
      } finally {
        fetchInFlight = false;
        if (!disposed && pendingFetch) {
          void drainFetchQueue();
        }
      }
    };

    const scheduleFetch = (position: monaco.Position, model: monaco.editor.ITextModel) => {
      if (disposed) {
        return;
      }
      const target = { line: position.lineNumber, column: position.column };
      const alreadyScheduled =
        scheduledTarget?.line === target.line &&
        scheduledTarget?.column === target.column &&
        (debounceTimer !== undefined || fetchInFlight);
      if (alreadyScheduled) {
        return;
      }

      scheduledTarget = target;
      if (debounceTimer !== undefined) {
        clearTimeout(debounceTimer);
      }
      debounceTimer = setTimeout(() => {
        debounceTimer = undefined;
        if (disposed) {
          return;
        }
        pendingFetch = { position, model };
        if (fetchInFlight) {
          fetchToken += 1;
          void api.abortCodeCompletion();
        }
        void drainFetchQueue();
      }, COMPLETION_DEBOUNCE_MS);
    };

    const provider = monaco.languages.registerInlineCompletionsProvider(languageId, {
      provideInlineCompletions: (model, position) => {
        if (disposed || model !== editor.getModel()) {
          return { items: [] };
        }
        if (cache && cache.line === position.lineNumber && cache.column === position.column) {
          return { items: cache.items, enableForwardStability: true };
        }

        return { items: [] };
      },
      freeInlineCompletions: () => {},
    });

    const contentDisposable = editor.onDidChangeModelContent(() => {
      const position = editor.getPosition();
      const model = editor.getModel();
      if (!position || !model) {
        return;
      }
      lastContentChangeAt = Date.now();
      clearAllPreviews();
      scheduledTarget = null;
      scheduleFetch(position, model);
    });

    const cursorDisposable = editor.onDidChangeCursorPosition((event) => {
      if (Date.now() - lastContentChangeAt < CURSOR_AFTER_CONTENT_GRACE_MS) {
        return;
      }
      const model = editor.getModel();
      if (!model) {
        return;
      }
      clearAllPreviews();
      scheduledTarget = null;
      scheduleFetch(event.position, model);
    });

    return () => {
      disposed = true;
      acceptActionDisposable.dispose();
      contentDisposable.dispose();
      cursorDisposable.dispose();
      if (debounceTimer !== undefined) {
        clearTimeout(debounceTimer);
        debounceTimer = undefined;
      }
      provider.dispose();
      fetchToken += 1;
      pendingFetch = null;
      scheduledTarget = null;
      clearAllPreviews();
      void api.abortCodeCompletion();
    };
  }, [api, editor, enabled, readOnly, relativePath]);

  useEffect(() => {
    if (!editor || !api || readOnly || !enabled) {
      return;
    }

    let journalTimer: ReturnType<typeof setTimeout> | undefined;
    const disposable = editor.onDidChangeModelContent(() => {
      if (journalTimer !== undefined) {
        clearTimeout(journalTimer);
      }
      journalTimer = setTimeout(() => {
        const current = readFileState();
        void api.recordCodeCompletionFileState({
          relativePath: current.relativePath,
          baselineText: current.baselineText,
          currentText: editor.getValue(),
        });
      }, JOURNAL_DEBOUNCE_MS);
    });

    return () => {
      if (journalTimer !== undefined) {
        clearTimeout(journalTimer);
      }
      disposable.dispose();
    };
  }, [api, editor, enabled, readOnly]);
}
