/** @vitest-environment jsdom */

import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

type FakeModel = {
  id: string;
  value: string;
  language: string;
  versionId: number;
  altVersionId: number;
  disposed: boolean;
  getValue: ReturnType<typeof vi.fn<() => string>>;
  getValueLength: ReturnType<typeof vi.fn<() => number>>;
  setValue: ReturnType<typeof vi.fn<(next: string) => void>>;
  getAlternativeVersionId: ReturnType<typeof vi.fn<() => number>>;
  getVersionId: ReturnType<typeof vi.fn<() => number>>;
  isDisposed: ReturnType<typeof vi.fn<() => boolean>>;
  dispose: ReturnType<typeof vi.fn<() => void>>;
};

type FakeEditor = {
  model: FakeModel | null;
  value: string;
  viewState: { cursorLine: number } | null;
  disposed: boolean;
  contentListeners: Set<() => void>;
  decorationCollections: Array<{
    clear: ReturnType<typeof vi.fn>;
    entries: unknown[];
    modelId: string | null;
  }>;
  getValue: ReturnType<typeof vi.fn>;
  setValue: ReturnType<typeof vi.fn>;
  getOption: ReturnType<typeof vi.fn>;
  getModel: ReturnType<typeof vi.fn>;
  setModel: ReturnType<typeof vi.fn>;
  saveViewState: ReturnType<typeof vi.fn>;
  restoreViewState: ReturnType<typeof vi.fn>;
  layout: ReturnType<typeof vi.fn>;
  getSelection: ReturnType<typeof vi.fn>;
  hasTextFocus: ReturnType<typeof vi.fn>;
  getContainerDomNode: ReturnType<typeof vi.fn>;
  setPosition: ReturnType<typeof vi.fn>;
  revealLineInCenter: ReturnType<typeof vi.fn>;
  focus: ReturnType<typeof vi.fn>;
  createDecorationsCollection: ReturnType<typeof vi.fn>;
  onDidChangeModelContent: ReturnType<typeof vi.fn>;
  onDidChangeCursorSelection: ReturnType<typeof vi.fn>;
  onDidFocusEditorText: ReturnType<typeof vi.fn>;
  onDidBlurEditorText: ReturnType<typeof vi.fn>;
  addCommand: ReturnType<typeof vi.fn>;
  trigger: ReturnType<typeof vi.fn>;
  getAction: ReturnType<typeof vi.fn>;
  executeEdits: ReturnType<typeof vi.fn>;
  dispose: ReturnType<typeof vi.fn>;
  simulateUserEdit: (nextValue: string, altVersionOverride?: number) => void;
};

const {
  createdEditors,
  createdModels,
  shikiDeferredRef,
  mockCreateEditor,
  mockCreateModel,
  mockSetModelLanguage,
  mockEnsureMonacoShikiReady,
} = vi.hoisted(() => {
  const createdEditors: FakeEditor[] = [];
  const createdModels: FakeModel[] = [];
  let nextModelId = 1;
  const shikiDeferredRef: { current: PromiseWithResolvers<void> | null } = {
    current: null,
  };

  const mockCreateModel = vi.fn((value: string, language = "plaintext"): FakeModel => {
    const model: FakeModel = {
      id: `model-${nextModelId++}`,
      value,
      language,
      versionId: 1,
      altVersionId: 1,
      disposed: false,
      getValue: vi.fn(() => model.value),
      getValueLength: vi.fn(() => model.value.length),
      setValue: vi.fn((next: string) => {
        model.value = next;
        model.versionId += 1;
        model.altVersionId += 1;
        for (const editor of createdEditors) {
          if (!editor.disposed && editor.model === model) {
            editor.value = next;
            for (const listener of editor.contentListeners) {
              listener();
            }
          }
        }
      }),
      getAlternativeVersionId: vi.fn(() => model.altVersionId),
      getVersionId: vi.fn(() => model.versionId),
      isDisposed: vi.fn(() => model.disposed),
      dispose: vi.fn(() => {
        model.disposed = true;
      }),
    };
    createdModels.push(model);
    return model;
  });

  const mockSetModelLanguage = vi.fn((model: FakeModel, language: string) => {
    model.language = language;
  });

  const mockCreateEditor = vi.fn(
    (
      container: HTMLElement,
      options: { value?: string; language?: string; model?: FakeModel | null },
    ) => {
      const contentListeners = new Set<() => void>();
      const decorationCollections: FakeEditor["decorationCollections"] = [];
      const initialModel =
        options.model !== undefined
          ? options.model
          : mockCreateModel(options.value ?? "", options.language ?? "plaintext");
      const editor: FakeEditor = {
        model: initialModel,
        value: initialModel?.value ?? "",
        viewState: { cursorLine: 1 },
        disposed: false,
        contentListeners,
        decorationCollections,
        getValue: vi.fn(() => editor.model?.getValue() ?? ""),
        setValue: vi.fn((next: string) => {
          if (!editor.model) {
            return;
          }
          editor.model.setValue(next);
          editor.value = next;
        }),
        getOption: vi.fn(() => false),
        getModel: vi.fn(() => (editor.disposed ? null : editor.model)),
        setModel: vi.fn((nextModel: FakeModel | null) => {
          editor.model = nextModel;
          editor.value = nextModel?.value ?? "";
        }),
        saveViewState: vi.fn(() => (editor.viewState ? { ...editor.viewState } : null)),
        restoreViewState: vi.fn((state: { cursorLine: number } | null) => {
          editor.viewState = state ? { ...state } : null;
        }),
        layout: vi.fn(),
        getSelection: vi.fn(() => null),
        hasTextFocus: vi.fn(() => false),
        getContainerDomNode: vi.fn(() => container),
        setPosition: vi.fn((pos: { lineNumber: number }) => {
          editor.viewState = { cursorLine: pos.lineNumber };
        }),
        revealLineInCenter: vi.fn(),
        focus: vi.fn(),
        createDecorationsCollection: vi.fn((entries: unknown[]) => {
          const col = { clear: vi.fn(), entries, modelId: editor.model?.id ?? null };
          decorationCollections.push(col);
          return col;
        }),
        onDidChangeModelContent: vi.fn((listener: () => void) => {
          contentListeners.add(listener);
          return { dispose: () => contentListeners.delete(listener) };
        }),
        onDidChangeCursorSelection: vi.fn(() => ({ dispose: vi.fn() })),
        onDidFocusEditorText: vi.fn(() => ({ dispose: vi.fn() })),
        onDidBlurEditorText: vi.fn(() => ({ dispose: vi.fn() })),
        addCommand: vi.fn(() => "cmd-id"),
        trigger: vi.fn(),
        getAction: vi.fn(() => undefined),
        executeEdits: vi.fn(),
        dispose: vi.fn(() => {
          editor.disposed = true;
        }),
        simulateUserEdit(nextValue: string, altVersionOverride?: number) {
          if (!editor.model) {
            return;
          }
          editor.model.value = nextValue;
          editor.model.versionId += 1;
          editor.model.altVersionId = altVersionOverride ?? editor.model.altVersionId + 1;
          editor.value = nextValue;
          for (const listener of contentListeners) {
            listener();
          }
        },
      };
      createdEditors.push(editor);
      return editor;
    },
  );
  const mockEnsureMonacoShikiReady = vi.fn(() => {
    if (shikiDeferredRef.current) {
      return shikiDeferredRef.current.promise;
    }
    return Promise.resolve();
  });
  return {
    createdEditors,
    createdModels,
    shikiDeferredRef,
    mockCreateEditor,
    mockCreateModel,
    mockSetModelLanguage,
    mockEnsureMonacoShikiReady,
  };
});

vi.mock("monaco-editor/esm/vs/editor/editor.main.js", () => ({}));
vi.mock("monaco-editor/esm/vs/editor/editor.api", () => ({
  editor: {
    create: mockCreateEditor,
    createModel: mockCreateModel,
    setModelLanguage: mockSetModelLanguage,
    EditorOption: { readOnly: 91 },
  },
  KeyMod: { CtrlCmd: 2048 },
  KeyCode: { KeyS: 49, Tab: 2 },
  Range: class MockRange {
    constructor(
      public startLineNumber: number,
      public startColumn: number,
      public endLineNumber: number,
      public endColumn: number,
    ) {}
  },
}));

vi.mock("monaco-editor/min/vs/editor/editor.main.css", () => ({}));
vi.mock("@/styles/monaco-editor-overrides.css", () => ({}));
vi.mock("@/lib/monaco-environment", () => ({ ensureMonacoWorkers: vi.fn() }));
vi.mock("@/lib/monaco-shiki", () => ({
  ensureMonacoShikiReady: mockEnsureMonacoShikiReady,
  isMonacoShikiReady: () => true,
}));
vi.mock("@/lib/monaco-theme", () => ({
  applySpiritMonacoEditorTheme: vi.fn(),
  syncMonacoThemeFromDocument: vi.fn(),
}));
vi.mock("@/lib/edit-command-targets", () => ({
  notifyEditCommandTargetsChanged: vi.fn(),
  readEditClipboardText: vi.fn(() => ""),
  registerEditCommandTarget: vi.fn(() => () => {}),
  writeEditClipboardText: vi.fn(),
}));
vi.mock("@/hooks/use-monaco-selection-action-menu", () => ({
  readMonacoSelectionText: vi.fn(() => ""),
}));

import { WorkspaceMonacoEditor } from "@/components/workspace-monaco-editor";

beforeEach(() => {
  createdEditors.length = 0;
  createdModels.length = 0;
  shikiDeferredRef.current = null;
  mockCreateEditor.mockClear();
  mockCreateModel.mockClear();
  mockSetModelLanguage.mockClear();
  mockEnsureMonacoShikiReady.mockClear();
});

afterEach(() => {
  cleanup();
});

describe("WorkspaceMonacoEditor effect regressions", () => {
  test("reads latest initialText and baselineText after async ensureMonacoShikiReady resolves", async () => {
    shikiDeferredRef.current = Promise.withResolvers<void>();
    const onDirtyChange = vi.fn();

    const { rerender } = render(
      <WorkspaceMonacoEditor
        relativePath="notes.md"
        initialText=""
        baselineText=""
        onSave={vi.fn(async () => undefined)}
        onDirtyChange={onDirtyChange}
      />,
    );

    // File content arrives while Shiki initialization is still pending, with unsaved draft != baseline.
    rerender(
      <WorkspaceMonacoEditor
        relativePath="notes.md"
        initialText="draft-edit"
        baselineText="saved-original"
        onSave={vi.fn(async () => undefined)}
        onDirtyChange={onDirtyChange}
      />,
    );

    await act(async () => {
      shikiDeferredRef.current!.resolve();
      await Promise.resolve();
    });

    expect(createdEditors).toHaveLength(1);
    const editor = createdEditors[0]!;
    expect(mockCreateModel).toHaveBeenCalledWith("draft-edit", "markdown");
    expect(editor.model?.setValue).not.toHaveBeenCalled();
    expect(editor.value).toBe("draft-edit");

    act(() => {
      editor.simulateUserEdit("saved-original");
    });
    expect(onDirtyChange).toHaveBeenLastCalledWith(false);
  });

  test("does not wipe non-Markdown edits when baselineText updates and does not roll back rapid Markdown echoes", async () => {
    const onDirtyChange = vi.fn();
    const { rerender } = render(
      <WorkspaceMonacoEditor
        relativePath="src/app.ts"
        initialText="original"
        baselineText="original"
        onSave={vi.fn(async () => undefined)}
        onDirtyChange={onDirtyChange}
      />,
    );

    await act(async () => {
      await Promise.resolve();
    });

    const editor = createdEditors[0]!;
    const model = editor.model!;
    act(() => {
      editor.simulateUserEdit("original + unsaved edit");
    });
    expect(model.setValue).not.toHaveBeenCalled();

    rerender(
      <WorkspaceMonacoEditor
        relativePath="src/app.ts"
        initialText="original"
        baselineText="updated-baseline"
        onSave={vi.fn(async () => undefined)}
        onDirtyChange={onDirtyChange}
      />,
    );
    expect(model.setValue).not.toHaveBeenCalled();
    expect(editor.value).toBe("original + unsaved edit");

    rerender(
      <WorkspaceMonacoEditor
        relativePath="src/app.ts"
        initialText="reloaded-from-disk"
        baselineText="reloaded-from-disk"
        onSave={vi.fn(async () => undefined)}
        onDirtyChange={onDirtyChange}
      />,
    );
    expect(model.setValue).toHaveBeenCalledTimes(1);
    expect(editor.value).toBe("reloaded-from-disk");

    cleanup();
    createdEditors.length = 0;

    // Rapid Markdown typing: user types "a" then "ab" before Render 1 ("a") commits.
    const emitted: string[] = [];
    const md = render(
      <WorkspaceMonacoEditor
        relativePath="README.md"
        initialText=""
        baselineText=""
        onSave={vi.fn(async () => undefined)}
        onTextChange={(value) => emitted.push(value)}
      />,
    );

    await act(async () => {
      await Promise.resolve();
    });

    const mdEditor = createdEditors[0]!;
    const mdModel = mdEditor.model!;
    act(() => {
      mdEditor.simulateUserEdit("a");
      mdEditor.simulateUserEdit("ab");
    });
    expect(emitted).toEqual(["a", "ab"]);

    md.rerender(
      <WorkspaceMonacoEditor
        relativePath="README.md"
        initialText="a"
        baselineText=""
        onSave={vi.fn(async () => undefined)}
        onTextChange={(value) => emitted.push(value)}
      />,
    );
    expect(mdModel.setValue).not.toHaveBeenCalled();
    expect(mdEditor.value).toBe("ab");
  });

  test("applies search decorations and revealLocation once activeEditor mounts", async () => {
    const onRevealConsumed = vi.fn();

    const { rerender, unmount } = render(
      <WorkspaceMonacoEditor
        relativePath="src/index.ts"
        initialText="line1\nline2"
        onSave={vi.fn(async () => undefined)}
        revealLocation={{ line: 2, column: 3 }}
        onRevealConsumed={onRevealConsumed}
        searchMatchRanges={[{ line: 2, startColumn: 1, endColumn: 6 }]}
      />,
    );

    await act(async () => {
      await Promise.resolve();
    });

    expect(createdEditors).toHaveLength(1);
    const editor = createdEditors[0]!;
    const model = editor.model!;
    expect(editor.setPosition).toHaveBeenCalledWith({ lineNumber: 2, column: 3 });
    expect(editor.revealLineInCenter).toHaveBeenCalledWith(2);
    expect(editor.focus).toHaveBeenCalledTimes(1);
    expect(onRevealConsumed).toHaveBeenCalledTimes(1);
    expect(editor.decorationCollections).toHaveLength(1);

    rerender(
      <WorkspaceMonacoEditor
        relativePath="src/index.ts"
        initialText="line1\nline2"
        onSave={vi.fn(async () => undefined)}
        revealLocation={null}
        onRevealConsumed={onRevealConsumed}
        searchMatchRanges={[]}
      />,
    );

    expect(createdEditors).toHaveLength(1);
    expect(editor.dispose).not.toHaveBeenCalled();
    expect(editor.decorationCollections[0]!.clear).toHaveBeenCalledTimes(1);

    unmount();
    expect(editor.dispose).toHaveBeenCalledTimes(1);
    expect(model.dispose).toHaveBeenCalledTimes(1);
  });

  test("reuses the live editor, swaps cached models, preserves view state, and applies reveal/decorations to the new model", async () => {
    const onRevealConsumed = vi.fn();

    const { rerender, unmount } = render(
      <WorkspaceMonacoEditor
        relativePath="/ext/a.ts"
        initialText={"a1\na2"}
        onSave={vi.fn(async () => undefined)}
        onRevealConsumed={onRevealConsumed}
      />,
    );

    await act(async () => {
      await Promise.resolve();
    });

    expect(createdEditors).toHaveLength(1);
    expect(createdModels).toHaveLength(1);
    const editor = createdEditors[0]!;
    const modelA = createdModels[0]!;
    editor.viewState = { cursorLine: 2 };
    editor.setPosition.mockClear();
    editor.revealLineInCenter.mockClear();
    editor.focus.mockClear();
    editor.createDecorationsCollection.mockClear();
    onRevealConsumed.mockClear();

    // Switch to file B with revealLocation and searchMatchRanges in the same commit.
    rerender(
      <WorkspaceMonacoEditor
        relativePath="/ext/b.ts"
        initialText={"b1\nb2\nb3"}
        onSave={vi.fn(async () => undefined)}
        revealLocation={{ line: 3, column: 2 }}
        onRevealConsumed={onRevealConsumed}
        searchMatchRanges={[{ line: 3, startColumn: 1, endColumn: 3 }]}
      />,
    );

    // Editor is reused, not disposed; model A is cached (not disposed) and its view state is saved.
    expect(createdEditors).toHaveLength(1);
    expect(editor.dispose).not.toHaveBeenCalled();
    expect(modelA.dispose).not.toHaveBeenCalled();
    expect(editor.saveViewState).toHaveBeenCalledTimes(1);
    expect(createdModels).toHaveLength(2);
    const modelB = createdModels[1]!;
    expect(editor.setModel).toHaveBeenLastCalledWith(modelB);
    expect(editor.value).toBe("b1\nb2\nb3");
    expect(editor.setPosition).toHaveBeenCalledWith({ lineNumber: 3, column: 2 });
    expect(editor.revealLineInCenter).toHaveBeenCalledWith(3);
    expect(editor.focus).toHaveBeenCalledTimes(1);
    expect(onRevealConsumed).toHaveBeenCalledTimes(1);
    expect(editor.decorationCollections).toHaveLength(1);
    expect(editor.decorationCollections[0]!.modelId).toBe(modelB.id);

    // Switch back to file A: reuses cached model A and restores saved view state.
    rerender(
      <WorkspaceMonacoEditor
        relativePath="/ext/a.ts"
        initialText={"a1\na2"}
        onSave={vi.fn(async () => undefined)}
        revealLocation={null}
        onRevealConsumed={onRevealConsumed}
        searchMatchRanges={[]}
      />,
    );

    expect(createdEditors).toHaveLength(1);
    expect(createdModels).toHaveLength(2);
    expect(editor.setModel).toHaveBeenLastCalledWith(modelA);
    expect(editor.restoreViewState).toHaveBeenCalledWith({ cursorLine: 2 });
    expect(editor.decorationCollections[0]!.clear).toHaveBeenCalledTimes(1);

    // Unmount disposes the editor and every cached model cleanly.
    unmount();
    expect(editor.dispose).toHaveBeenCalledTimes(1);
    expect(modelA.dispose).toHaveBeenCalledTimes(1);
    expect(modelB.dispose).toHaveBeenCalledTimes(1);
  });

  test("evicts and disposes the least-recently-used cached model beyond the cache limit", async () => {
    const { rerender, unmount } = render(
      <WorkspaceMonacoEditor
        relativePath="src/file-0.ts"
        initialText="file 0"
        onSave={vi.fn(async () => undefined)}
      />,
    );

    await act(async () => {
      await Promise.resolve();
    });

    for (let i = 1; i <= 17; i += 1) {
      rerender(
        <WorkspaceMonacoEditor
          relativePath={`src/file-${i}.ts`}
          initialText={`file ${i}`}
          onSave={vi.fn(async () => undefined)}
        />,
      );
    }

    expect(createdEditors).toHaveLength(1);
    expect(createdModels).toHaveLength(18);
    // Cache holds 16 models, so the 2 oldest models (file-0 and file-1) were evicted and disposed.
    expect(createdModels[0]!.disposed).toBe(true);
    expect(createdModels[1]!.disposed).toBe(true);
    expect(createdModels[2]!.disposed).toBe(false);
    expect(createdModels[17]!.disposed).toBe(false);

    unmount();
    expect(createdModels.every((m) => m.disposed)).toBe(true);
  });
});
