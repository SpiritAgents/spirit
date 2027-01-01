/** @vitest-environment jsdom */

import "@/lib/i18n";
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
  getLineCount: () => number;
  getLineMaxColumn: (line: number) => number;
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
  setSelection: ReturnType<typeof vi.fn>;
  revealRangeInCenter: ReturnType<typeof vi.fn>;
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
      getLineCount: () => model.value.split("\n").length,
      getLineMaxColumn: (line) => model.value.split("\n")[line - 1]!.length + 1,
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
        setSelection: vi.fn(),
        revealRangeInCenter: vi.fn(),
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

vi.mock("@/components/workspace-file-selection-menu", () => ({
  FileMonacoSelectionMenu: () => null,
}));
vi.mock("@/hooks/useHostApi", () => ({ useHostApi: () => ({ api: null }) }));
vi.mock("@/components/workspace-files-tab/workspace-files-sidebar-pane", () => ({
  WorkspaceFilesSidebarPane: () => null,
}));
vi.mock("@/components/workspace-files-tab/workspace-files-explorer-toolbar", () => ({
  WorkspaceFilesExplorerToolbar: () => null,
}));
vi.mock("@/components/workspace-files-tab/workspace-files-markdown-preview", () => ({
  WorkspaceFilesMarkdownPreview: () => null,
}));

import { WorkspaceFilesTab, type WorkspaceFilesTabProps } from "@/components/workspace-files-tab";
import {
  WorkspaceMonacoEditor,
  type WorkspaceMonacoEditorHandle,
} from "@/components/workspace-monaco-editor";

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

  test("selects complete source lines through the last available character", async () => {
    const onRevealConsumed = vi.fn();
    const { unmount } = render(
      <WorkspaceMonacoEditor
        relativePath="docs/guide.md"
        initialText={"Title\nFirst\nLast"}
        onSave={vi.fn(async () => undefined)}
        revealLocation={{ line: 2, endLine: 300 }}
        onRevealConsumed={onRevealConsumed}
      />,
    );
    await act(async () => {
      await Promise.resolve();
    });
    const editor = createdEditors[0]!;
    const range = { startLineNumber: 2, startColumn: 1, endLineNumber: 3, endColumn: 5 };
    expect(editor.setSelection).toHaveBeenCalledWith(range);
    expect(editor.revealRangeInCenter).toHaveBeenCalledWith(range);
    expect(onRevealConsumed).toHaveBeenCalledTimes(1);
    unmount();
  });

  test("applies search decorations and revealLocation once activeEditor mounts", async () => {
    const onRevealConsumed = vi.fn();

    const { rerender, unmount } = render(
      <WorkspaceMonacoEditor
        relativePath="src/index.ts"
        initialText={"line1\nline2"}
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
        initialText={"line1\nline2"}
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

  test("tracks dirty state without calling getValue() on non-Markdown keystrokes and undo, while verifying same-length edits", async () => {
    const onDirtyChange = vi.fn();
    render(
      <WorkspaceMonacoEditor
        relativePath="src/large.ts"
        initialText="hello world"
        baselineText="hello world"
        onSave={vi.fn(async () => undefined)}
        onDirtyChange={onDirtyChange}
      />,
    );

    await act(async () => {
      await Promise.resolve();
    });

    const editor = createdEditors[0]!;
    const model = editor.model!;
    const baselineAltVersion = model.altVersionId;
    model.getValue.mockClear();

    // Typing extra characters changes length -> dirty=true without calling getValue().
    act(() => {
      editor.simulateUserEdit("hello world!");
      editor.simulateUserEdit("hello world!!");
    });
    expect(onDirtyChange).toHaveBeenLastCalledWith(true);
    expect(model.getValue).not.toHaveBeenCalled();

    // Undo back to saved alternativeVersionId -> dirty=false without calling getValue().
    act(() => {
      editor.simulateUserEdit("hello world", baselineAltVersion);
    });
    expect(onDirtyChange).toHaveBeenLastCalledWith(false);
    expect(model.getValue).not.toHaveBeenCalled();

    // Same-length modification with a new altVersionId falls back to exact comparison.
    act(() => {
      editor.simulateUserEdit("hello worlD", baselineAltVersion + 9);
    });
    expect(onDirtyChange).toHaveBeenLastCalledWith(true);
    expect(model.getValue).toHaveBeenCalledTimes(1);

    // Backspace/retype back to identical content with new altVersionId marks clean and caches altVersionId.
    act(() => {
      editor.simulateUserEdit("hello world", baselineAltVersion + 10);
    });
    expect(onDirtyChange).toHaveBeenLastCalledWith(false);
    expect(model.getValue).toHaveBeenCalledTimes(2);
  });

  test("suppresses rapid Markdown undo/redo echoes with exact equality while applying external edits", async () => {
    const emitted: string[] = [];
    const { rerender } = render(
      <WorkspaceMonacoEditor
        relativePath="docs/guide.md"
        initialText="start"
        baselineText="start"
        onSave={vi.fn(async () => undefined)}
        onTextChange={(value) => emitted.push(value)}
      />,
    );

    await act(async () => {
      await Promise.resolve();
    });

    const editor = createdEditors[0]!;
    const model = editor.model!;
    act(() => {
      editor.simulateUserEdit("start1");
      editor.simulateUserEdit("start12");
      editor.simulateUserEdit("start1"); // undo
    });
    expect(emitted).toEqual(["start1", "start12", "start1"]);

    // Echo for intermediate state "start1" is suppressed without calling setValue.
    rerender(
      <WorkspaceMonacoEditor
        relativePath="docs/guide.md"
        initialText="start1"
        baselineText="start"
        onSave={vi.fn(async () => undefined)}
        onTextChange={(value) => emitted.push(value)}
      />,
    );
    expect(model.setValue).not.toHaveBeenCalled();

    // Genuine external edit (same length as "start1" but different content) is NOT suppressed.
    rerender(
      <WorkspaceMonacoEditor
        relativePath="docs/guide.md"
        initialText="extrn!"
        baselineText="extrn!"
        onSave={vi.fn(async () => undefined)}
        onTextChange={(value) => emitted.push(value)}
      />,
    );
    expect(model.setValue).toHaveBeenCalledTimes(1);
    expect(editor.value).toBe("extrn!");
  });

  test("does not swallow a single-character interior external edit on a >20KB file as an echo", async () => {
    const baseText = "a".repeat(24 * 1024);
    const localEdit = `${baseText.slice(0, 12_000)}x${baseText.slice(12_001)}`;
    const externalEdit = `${localEdit.slice(0, 12_345)}z${localEdit.slice(12_346)}`;
    const emitted: string[] = [];

    const { rerender } = render(
      <WorkspaceMonacoEditor
        relativePath="docs/large.md"
        initialText={baseText}
        baselineText={baseText}
        onSave={vi.fn(async () => undefined)}
        onTextChange={(value) => emitted.push(value)}
      />,
    );

    await act(async () => {
      await Promise.resolve();
    });

    const editor = createdEditors[0]!;
    const model = editor.model!;
    act(() => {
      editor.simulateUserEdit(localEdit);
    });
    expect(emitted).toEqual([localEdit]);

    // External update differs from the pending echo by a single interior character at offset 12,345.
    rerender(
      <WorkspaceMonacoEditor
        relativePath="docs/large.md"
        initialText={externalEdit}
        baselineText={externalEdit}
        onSave={vi.fn(async () => undefined)}
        onTextChange={(value) => emitted.push(value)}
      />,
    );
    expect(model.setValue).toHaveBeenCalledTimes(1);
    expect(editor.value).toBe(externalEdit);
  });

  test("resets stale non-Markdown edits after detouring through a non-editor entry while inactive", async () => {
    const onDirtyChange = vi.fn();
    const { rerender } = render(
      <WorkspaceMonacoEditor
        modelKey="workspace:src/a.ts"
        active
        relativePath="src/a.ts"
        initialText="disk-a"
        baselineText="disk-a"
        onSave={vi.fn(async () => undefined)}
        onDirtyChange={onDirtyChange}
      />,
    );

    await act(async () => {
      await Promise.resolve();
    });

    const editor = createdEditors[0]!;
    act(() => {
      editor.simulateUserEdit("unsaved-local-edit");
    });
    expect(editor.value).toBe("unsaved-local-edit");
    expect(onDirtyChange).toHaveBeenLastCalledWith(true);

    // User switches in the same tab to an image or Markdown preview (active becomes false, modelKey changes).
    rerender(
      <WorkspaceMonacoEditor
        modelKey="workspace:README.md"
        active={false}
        relativePath="README.md"
        initialText="# readme"
        baselineText="# readme"
        onSave={vi.fn(async () => undefined)}
        onDirtyChange={onDirtyChange}
      />,
    );

    // Returning to src/a.ts must sync back to disk-a and report dirty=false instead of resurrecting stale edits.
    rerender(
      <WorkspaceMonacoEditor
        modelKey="workspace:src/a.ts"
        active
        relativePath="src/a.ts"
        initialText="disk-a"
        baselineText="disk-a"
        onSave={vi.fn(async () => undefined)}
        onDirtyChange={onDirtyChange}
      />,
    );

    expect(editor.value).toBe("disk-a");
    expect(onDirtyChange).toHaveBeenLastCalledWith(false);
  });

  test("does not leak onTextChange or onDirtyChange when an async save resolves after switching files", async () => {
    const saveDeferred = Promise.withResolvers<void>();
    const onSave = vi.fn(() => saveDeferred.promise);
    const onTextChange = vi.fn();
    const onDirtyChange = vi.fn();
    const ref = { current: null as WorkspaceMonacoEditorHandle | null };

    const { rerender } = render(
      <WorkspaceMonacoEditor
        ref={ref}
        modelKey="workspace:a.md"
        relativePath="a.md"
        initialText="a-initial"
        baselineText="a-initial"
        onSave={onSave}
        onTextChange={onTextChange}
        onDirtyChange={onDirtyChange}
      />,
    );

    await act(async () => {
      await Promise.resolve();
    });

    const editor = createdEditors[0]!;
    act(() => {
      editor.simulateUserEdit("a-edited");
    });
    onTextChange.mockClear();
    onDirtyChange.mockClear();

    const savePromise = ref.current!.save();

    // Switch to b.md before a.md's save settles.
    rerender(
      <WorkspaceMonacoEditor
        ref={ref}
        modelKey="workspace:b.md"
        relativePath="b.md"
        initialText="b-initial"
        baselineText="b-initial"
        onSave={onSave}
        onTextChange={onTextChange}
        onDirtyChange={onDirtyChange}
      />,
    );
    onTextChange.mockClear();
    onDirtyChange.mockClear();

    await act(async () => {
      saveDeferred.resolve();
      await savePromise;
    });

    expect(onTextChange).not.toHaveBeenCalled();
    expect(onDirtyChange).not.toHaveBeenCalled();
  });
});

describe("workspace file refreshes with a live Monaco model", () => {
  async function openFile(initialPath = "a.ts") {
    const read = vi
      .fn<WorkspaceFilesTabProps["readWorkspaceTextFile"]>()
      .mockResolvedValueOnce({ text: "original" })
      .mockResolvedValue({ text: "external" });
    const write = vi
      .fn<WorkspaceFilesTabProps["writeWorkspaceTextFile"]>()
      .mockResolvedValue(undefined);
    const onDirtyChange = vi.fn();
    const view = (revision: number, path = initialPath, mode: "preview" | "edit" = "edit") => (
      <WorkspaceFilesTab
        workspaceRoot="/repo"
        initialWorkspacePath={initialPath}
        fileRevealEnabled
        fileRevealPath={path}
        fileRevealViewMode={mode}
        autoRevealFileNonce={1}
        listExplorerChildren={vi.fn()}
        readHostTextFile={vi.fn()}
        writeHostTextFile={vi.fn()}
        readWorkspaceTextFile={read}
        writeWorkspaceTextFile={write}
        onDirtyChange={onDirtyChange}
        workspaceContentInvalidation={{ revision, paths: [path], reason: "agent-file-change" }}
      />
    );
    const { rerender } = render(view(0));
    await act(async () => Promise.resolve());
    const editor = createdEditors[0]!;
    expect(editor.value).toBe("original");
    return {
      editor,
      read,
      write,
      onDirtyChange,
      refresh: (...args: Parameters<typeof view>) => rerender(view(...args)),
      save: editor.addCommand.mock.calls[0]![1] as () => void,
    };
  }

  test("skips matching refreshes until a non-Markdown draft is saved", async () => {
    const { editor, refresh, read, write, onDirtyChange, save } = await openFile();
    act(() => editor.simulateUserEdit("unsaved draft"));
    await act(async () => refresh(1));
    expect(editor.value).toBe("unsaved draft");
    expect(editor.model!.getValue).not.toHaveBeenCalled();
    expect(read).toHaveBeenCalledOnce();
    expect(onDirtyChange).toHaveBeenLastCalledWith(true);

    await act(async () => save());
    expect(write).toHaveBeenCalledWith({ relativePath: "a.ts", text: "unsaved draft" });
    expect(onDirtyChange).toHaveBeenLastCalledWith(false);
    await act(async () => refresh(2));
    expect(editor.value).toBe("external");
    expect(read).toHaveBeenCalledTimes(2);
  });

  test("protects edits made while a refresh is pending", async () => {
    const { editor, refresh, read, onDirtyChange } = await openFile();
    const pending = Promise.withResolvers<{ text: string }>();
    read.mockReturnValueOnce(pending.promise);
    refresh(1);
    expect(read).toHaveBeenCalledTimes(2);
    await act(async () => {
      editor.simulateUserEdit("new local text");
      pending.resolve({ text: "older disk text" });
    });
    expect(editor.value).toBe("new local text");
    expect(onDirtyChange).toHaveBeenLastCalledWith(true);
  });

  test("a refresh started before editing cannot roll back a completed save", async () => {
    const { editor, refresh, read, save } = await openFile();
    const pending = Promise.withResolvers<{ text: string }>();
    read.mockReturnValueOnce(pending.promise);
    refresh(1);
    act(() => editor.simulateUserEdit("saved edit"));
    await act(async () => save());
    await act(async () => pending.resolve({ text: "older disk text" }));
    expect(editor.value).toBe("saved edit");
    await act(async () => refresh(2));
    expect(editor.value).toBe("external");
  });

  test("undo allows a later revision to refresh without replaying a skipped revision", async () => {
    const { editor, refresh, read } = await openFile();
    const originalVersion = editor.model!.altVersionId;
    act(() => editor.simulateUserEdit("unsaved draft"));
    await act(async () => refresh(1));
    act(() => editor.simulateUserEdit("original", originalVersion));
    await act(async () => refresh(1));
    expect(editor.value).toBe("original");
    expect(read).toHaveBeenCalledOnce();
    await act(async () => refresh(2));
    expect(editor.value).toBe("external");
    expect(read).toHaveBeenCalledTimes(2);
  });

  test("Markdown can refresh in preview after saving with the editor hidden", async () => {
    const { editor, refresh, read, write, save } = await openFile("notes.md");
    const pending = Promise.withResolvers<void>();
    write.mockReturnValueOnce(pending.promise);
    act(() => editor.simulateUserEdit("local notes"));
    act(save);
    refresh(0, "notes.md", "preview");
    await act(async () => pending.resolve());
    await act(async () => refresh(1, "notes.md", "preview"));
    expect(read).toHaveBeenCalledTimes(2);
    await act(async () => refresh(1));
    expect(editor.value).toBe("external");
  });

  test("a failed save keeps the draft protected without blocking a different file", async () => {
    const { editor, refresh, read, write, save } = await openFile();
    act(() => editor.simulateUserEdit("unsaved draft"));
    write.mockRejectedValueOnce(new Error("write failed"));
    await act(async () => save());
    await act(async () => refresh(1));
    expect(editor.value).toBe("unsaved draft");
    expect(read).toHaveBeenCalledOnce();

    read.mockResolvedValueOnce({ text: "second file" });
    await act(async () => refresh(1, "b.ts"));
    expect(editor.value).toBe("second file");
    await act(async () => refresh(2, "b.ts"));
    expect(editor.value).toBe("external");
    expect(read).toHaveBeenCalledTimes(3);
  });
});
