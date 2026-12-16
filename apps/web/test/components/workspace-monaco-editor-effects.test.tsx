/** @vitest-environment jsdom */

import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

type FakeEditor = {
  value: string;
  readOnly: boolean;
  disposed: boolean;
  contentListeners: Set<() => void>;
  decorationCollections: Array<{ clear: ReturnType<typeof vi.fn>; entries: unknown[] }>;
  getValue: ReturnType<typeof vi.fn>;
  setValue: ReturnType<typeof vi.fn>;
  updateOptions: ReturnType<typeof vi.fn>;
  getOption: ReturnType<typeof vi.fn>;
  getModel: ReturnType<typeof vi.fn>;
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
  simulateUserEdit: (nextValue: string) => void;
};

const { createdEditors, shikiDeferredRef, mockCreateEditor, mockEnsureMonacoShikiReady } =
  vi.hoisted(() => {
    const createdEditors: FakeEditor[] = [];
    const shikiDeferredRef: { current: ReturnType<typeof createDeferred<void>> | null } = {
      current: null,
    };
    const mockCreateEditor = vi.fn(
      (container: HTMLElement, options: { value?: string; readOnly?: boolean }) => {
        const contentListeners = new Set<() => void>();
        const decorationCollections: FakeEditor["decorationCollections"] = [];
        const editor: FakeEditor = {
          value: options.value ?? "",
          readOnly: Boolean(options.readOnly),
          disposed: false,
          contentListeners,
          decorationCollections,
          getValue: vi.fn(() => editor.value),
          setValue: vi.fn((next: string) => {
            editor.value = next;
            for (const listener of contentListeners) {
              listener();
            }
          }),
          updateOptions: vi.fn((next: { readOnly?: boolean }) => {
            if (next.readOnly !== undefined) {
              editor.readOnly = next.readOnly;
            }
          }),
          getOption: vi.fn(() => editor.readOnly),
          getModel: vi.fn(() => (editor.disposed ? null : { id: "model" })),
          getSelection: vi.fn(() => null),
          hasTextFocus: vi.fn(() => false),
          getContainerDomNode: vi.fn(() => container),
          setPosition: vi.fn(),
          revealLineInCenter: vi.fn(),
          focus: vi.fn(),
          createDecorationsCollection: vi.fn((entries: unknown[]) => {
            const col = { clear: vi.fn(), entries };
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
          simulateUserEdit(nextValue: string) {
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
      shikiDeferredRef,
      mockCreateEditor,
      mockEnsureMonacoShikiReady,
    };
  });

vi.mock("monaco-editor/esm/vs/editor/editor.main.js", () => ({}));
vi.mock("monaco-editor/esm/vs/editor/editor.api", () => ({
  editor: {
    create: mockCreateEditor,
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
vi.mock("@/hooks/use-monaco-code-completion", () => ({
  useMonacoCodeCompletion: vi.fn(),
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
  shikiDeferredRef.current = null;
  mockCreateEditor.mockClear();
  mockEnsureMonacoShikiReady.mockClear();
});

afterEach(() => {
  cleanup();
});

describe("WorkspaceMonacoEditor effect regressions", () => {
  test("reads latest initialText and baselineText after async ensureMonacoShikiReady resolves", async () => {
    shikiDeferredRef.current = createDeferred<void>();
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
    // Must create Monaco with latest initialText directly (not stale "" followed by setValue).
    expect(mockCreateEditor).toHaveBeenCalledWith(
      expect.any(HTMLElement),
      expect.objectContaining({ value: "draft-edit" }),
    );
    expect(editor.setValue).not.toHaveBeenCalled();
    expect(editor.value).toBe("draft-edit");

    // Reverting editor text back to baselineText ("saved-original") must report dirty=false,
    // proving baselineRef was initialized from baselineText rather than overwritten by initialText.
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
    act(() => {
      editor.simulateUserEdit("original + unsaved edit");
    });
    expect(editor.setValue).not.toHaveBeenCalled();

    // Updating baselineText alone must NEVER reset editor.setValue(initialText).
    rerender(
      <WorkspaceMonacoEditor
        relativePath="src/app.ts"
        initialText="original"
        baselineText="updated-baseline"
        onSave={vi.fn(async () => undefined)}
        onDirtyChange={onDirtyChange}
      />,
    );
    expect(editor.setValue).not.toHaveBeenCalled();
    expect(editor.value).toBe("original + unsaved edit");

    // Genuine external initialText change DOES apply setValue.
    rerender(
      <WorkspaceMonacoEditor
        relativePath="src/app.ts"
        initialText="reloaded-from-disk"
        baselineText="reloaded-from-disk"
        onSave={vi.fn(async () => undefined)}
        onDirtyChange={onDirtyChange}
      />,
    );
    expect(editor.setValue).toHaveBeenCalledTimes(1);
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
    act(() => {
      mdEditor.simulateUserEdit("a");
      mdEditor.simulateUserEdit("ab");
    });
    expect(emitted).toEqual(["a", "ab"]);

    // Parent commits lagging echo "a" while editor already holds "ab": must NOT roll back!
    md.rerender(
      <WorkspaceMonacoEditor
        relativePath="README.md"
        initialText="a"
        baselineText=""
        onSave={vi.fn(async () => undefined)}
        onTextChange={(value) => emitted.push(value)}
      />,
    );
    expect(mdEditor.setValue).not.toHaveBeenCalled();
    expect(mdEditor.value).toBe("ab");
  });

  test("toggles readOnly via updateOptions without recreating editor and applies search decorations and revealLocation once activeEditor mounts", async () => {
    const onRevealConsumed = vi.fn();

    const { rerender, unmount } = render(
      <WorkspaceMonacoEditor
        relativePath="src/index.ts"
        initialText="line1\nline2"
        readOnly={false}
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
    expect(editor.setPosition).toHaveBeenCalledWith({ lineNumber: 2, column: 3 });
    expect(editor.revealLineInCenter).toHaveBeenCalledWith(2);
    expect(editor.focus).toHaveBeenCalledTimes(1);
    expect(onRevealConsumed).toHaveBeenCalledTimes(1);
    expect(editor.decorationCollections).toHaveLength(1);

    // Toggling readOnly updates options in place without disposing/recreating Monaco.
    rerender(
      <WorkspaceMonacoEditor
        relativePath="src/index.ts"
        initialText="line1\nline2"
        readOnly
        onSave={vi.fn(async () => undefined)}
        revealLocation={null}
        onRevealConsumed={onRevealConsumed}
        searchMatchRanges={[]}
      />,
    );

    expect(createdEditors).toHaveLength(1);
    expect(editor.dispose).not.toHaveBeenCalled();
    expect(editor.updateOptions).toHaveBeenCalledWith({ readOnly: true });
    expect(editor.decorationCollections[0]!.clear).toHaveBeenCalledTimes(1);

    unmount();
    expect(editor.dispose).toHaveBeenCalledTimes(1);
  });

  test("does not operate on a disposed editor or drop revealLocation when relativePath changes in the same render", async () => {
    const onRevealConsumed = vi.fn();

    const { rerender } = render(
      <WorkspaceMonacoEditor
        relativePath="/ext/a.ts"
        initialText={"a1\na2"}
        readOnly={false}
        onSave={vi.fn(async () => undefined)}
        onRevealConsumed={onRevealConsumed}
      />,
    );

    await act(async () => {
      await Promise.resolve();
    });

    expect(createdEditors).toHaveLength(1);
    const editorA = createdEditors[0]!;
    editorA.setPosition.mockClear();
    editorA.revealLineInCenter.mockClear();
    editorA.focus.mockClear();
    editorA.createDecorationsCollection.mockClear();
    editorA.updateOptions.mockClear();
    editorA.setValue.mockClear();
    onRevealConsumed.mockClear();

    // Defer creation of the replacement editor so we can inspect the exact commit
    // where relativePath changes alongside revealLocation, searchMatchRanges, readOnly, and initialText.
    shikiDeferredRef.current = createDeferred<void>();

    rerender(
      <WorkspaceMonacoEditor
        relativePath="/ext/b.ts"
        initialText={"b1\nb2\nb3"}
        readOnly
        onSave={vi.fn(async () => undefined)}
        revealLocation={{ line: 3, column: 2 }}
        onRevealConsumed={onRevealConsumed}
        searchMatchRanges={[{ line: 3, startColumn: 1, endColumn: 3 }]}
      />,
    );

    expect(editorA.dispose).toHaveBeenCalledTimes(1);
    expect(editorA.setPosition).not.toHaveBeenCalled();
    expect(editorA.revealLineInCenter).not.toHaveBeenCalled();
    expect(editorA.focus).not.toHaveBeenCalled();
    expect(editorA.createDecorationsCollection).not.toHaveBeenCalled();
    expect(editorA.updateOptions).not.toHaveBeenCalled();
    expect(editorA.setValue).not.toHaveBeenCalled();
    expect(onRevealConsumed).not.toHaveBeenCalled();

    await act(async () => {
      shikiDeferredRef.current!.resolve();
      await Promise.resolve();
    });

    expect(createdEditors).toHaveLength(2);
    const editorB = createdEditors[1]!;
    expect(editorB.value).toBe("b1\nb2\nb3");
    expect(editorB.readOnly).toBe(true);
    expect(editorB.setPosition).toHaveBeenCalledWith({ lineNumber: 3, column: 2 });
    expect(editorB.revealLineInCenter).toHaveBeenCalledWith(3);
    expect(editorB.focus).toHaveBeenCalledTimes(1);
    expect(onRevealConsumed).toHaveBeenCalledTimes(1);
    expect(editorB.decorationCollections).toHaveLength(1);
  });
});
