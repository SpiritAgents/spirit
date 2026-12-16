/** @vitest-environment jsdom */

import { act, cleanup, render } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type * as Monaco from "monaco-editor/esm/vs/editor/editor.api";

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const { mockApiRef, mockRegisterInlineProvider } = vi.hoisted(() => ({
  mockApiRef: {
    current: {
      abortCodeCompletion: vi.fn(async () => undefined),
      requestCodeCompletion: vi.fn<(req: { relativePath: string }) => Promise<{ operations: [] }>>(
        async () => ({ operations: [] }),
      ),
      recordCodeCompletionFileState: vi.fn(async () => undefined),
    },
  },
  mockRegisterInlineProvider: vi.fn(() => ({ dispose: vi.fn() })),
}));

vi.mock("monaco-editor/esm/vs/editor/editor.api", () => ({
  KeyCode: { Tab: 2 },
  Range: class MockRange {
    constructor(
      public startLineNumber: number,
      public startColumn: number,
      public endLineNumber: number,
      public endColumn: number,
    ) {}
  },
  languages: {
    registerInlineCompletionsProvider: mockRegisterInlineProvider,
  },
}));

vi.mock("@/hooks/useHostApi", () => ({
  useHostApi: () => ({ api: mockApiRef.current }),
}));

vi.mock("@/lib/monaco-code-completion-delete-preview", () => ({
  applyDeletePreviewEdit: vi.fn(),
  DeleteDiffPreviewWidget: vi.fn(),
  deletePreviewDecoration: vi.fn(() => ({ range: {}, options: {} })),
}));

import { useMonacoCodeCompletion } from "@/hooks/use-monaco-code-completion";

type FakeCompletionEditor = {
  model: {
    getValue: () => string;
    getLineContent: (line: number) => string;
  } | null;
  position: { lineNumber: number; column: number };
  contentListeners: Set<() => void>;
  cursorListeners: Set<(event: { position: { lineNumber: number; column: number } }) => void>;
  activeActions: Set<string>;
  contextKey: { value: boolean; set: ReturnType<typeof vi.fn> };
  createContextKey: ReturnType<typeof vi.fn>;
  addAction: ReturnType<typeof vi.fn>;
  addCommand: ReturnType<typeof vi.fn>;
  getModel: ReturnType<typeof vi.fn>;
  getPosition: ReturnType<typeof vi.fn>;
  getValue: ReturnType<typeof vi.fn>;
  onDidChangeModelContent: ReturnType<typeof vi.fn>;
  onDidChangeCursorPosition: ReturnType<typeof vi.fn>;
  createDecorationsCollection: ReturnType<typeof vi.fn>;
  addContentWidget: ReturnType<typeof vi.fn>;
  removeContentWidget: ReturnType<typeof vi.fn>;
  trigger: ReturnType<typeof vi.fn>;
  emitContentChange: () => void;
};

function createFakeEditor(initialText = "const x = 1;"): FakeCompletionEditor {
  const contentListeners = new Set<() => void>();
  const cursorListeners = new Set<
    (event: { position: { lineNumber: number; column: number } }) => void
  >();
  const activeActions = new Set<string>();
  const contextKey = {
    value: false,
    set: vi.fn((next: boolean) => {
      contextKey.value = next;
    }),
  };

  const editor: FakeCompletionEditor = {
    model: {
      getValue: () => initialText,
      getLineContent: () => initialText,
    },
    position: { lineNumber: 1, column: initialText.length + 1 },
    contentListeners,
    cursorListeners,
    activeActions,
    contextKey,
    createContextKey: vi.fn(() => contextKey),
    addAction: vi.fn((descriptor: { id: string }) => {
      activeActions.add(descriptor.id);
      return {
        dispose: vi.fn(() => {
          activeActions.delete(descriptor.id);
        }),
      };
    }),
    addCommand: vi.fn(),
    getModel: vi.fn(() => editor.model),
    getPosition: vi.fn(() => editor.position),
    getValue: vi.fn(() => initialText),
    onDidChangeModelContent: vi.fn((listener: () => void) => {
      contentListeners.add(listener);
      return { dispose: () => contentListeners.delete(listener) };
    }),
    onDidChangeCursorPosition: vi.fn(
      (listener: (event: { position: { lineNumber: number; column: number } }) => void) => {
        cursorListeners.add(listener);
        return { dispose: () => cursorListeners.delete(listener) };
      },
    ),
    createDecorationsCollection: vi.fn(() => ({ clear: vi.fn() })),
    addContentWidget: vi.fn(),
    removeContentWidget: vi.fn(),
    trigger: vi.fn(),
    emitContentChange() {
      for (const listener of contentListeners) {
        listener();
      }
    },
  };
  return editor;
}

function Harness(props: {
  editor: Monaco.editor.IStandaloneCodeEditor | null;
  relativePath: string;
  enabled?: boolean;
  readOnly?: boolean;
  baselineText?: string;
}) {
  useMonacoCodeCompletion({
    editor: props.editor,
    relativePath: props.relativePath,
    enabled: props.enabled ?? true,
    readOnly: props.readOnly ?? false,
    baselineText: props.baselineText ?? "",
  });
  return null;
}

beforeEach(() => {
  vi.useFakeTimers();
  mockApiRef.current = {
    abortCodeCompletion: vi.fn(async () => undefined),
    requestCodeCompletion: vi.fn<(req: { relativePath: string }) => Promise<{ operations: [] }>>(
      async () => ({ operations: [] }),
    ),
    recordCodeCompletionFileState: vi.fn(async () => undefined),
  };
  mockRegisterInlineProvider.mockClear();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("useMonacoCodeCompletion effect regressions", () => {
  test("isolates fetch queue per effect lifecycle so stale relativePath never drains next lifecycle's pending fetch", async () => {
    const reqA = createDeferred<{ operations: [] }>();
    const reqB1 = createDeferred<{ operations: [] }>();
    const reqB2 = createDeferred<{ operations: [] }>();

    const requestedPaths: string[] = [];
    mockApiRef.current.requestCodeCompletion = vi.fn((req: { relativePath: string }) => {
      requestedPaths.push(req.relativePath);
      if (req.relativePath === "src/a.ts") {
        return reqA.promise;
      }
      return requestedPaths.filter((path) => path === "src/b.ts").length === 1
        ? reqB1.promise
        : reqB2.promise;
    });

    const editor = createFakeEditor();
    const { rerender } = render(
      <Harness
        editor={editor as unknown as Monaco.editor.IStandaloneCodeEditor}
        relativePath="src/a.ts"
      />,
    );

    // Trigger debounced completion request in lifecycle 1 ("src/a.ts").
    act(() => {
      editor.emitContentChange();
      vi.advanceTimersByTime(650);
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(requestedPaths).toEqual(["src/a.ts"]);

    // Switch relativePath to "src/b.ts" while "src/a.ts" request is still in flight.
    rerender(
      <Harness
        editor={editor as unknown as Monaco.editor.IStandaloneCodeEditor}
        relativePath="src/b.ts"
      />,
    );

    // Start first request in lifecycle 2 ("src/b.ts").
    act(() => {
      editor.emitContentChange();
      vi.advanceTimersByTime(650);
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(requestedPaths).toEqual(["src/a.ts", "src/b.ts"]);

    // Queue a second pending fetch in lifecycle 2 while reqB1 is still in flight.
    act(() => {
      editor.position = { lineNumber: 1, column: 2 };
      editor.emitContentChange();
      vi.advanceTimersByTime(650);
    });

    // Now settle stale lifecycle 1's reqA: its finally block must NOT clobber lifecycle 2's queue
    // or issue a completion request with stale "src/a.ts"!
    await act(async () => {
      reqA.resolve({ operations: [] });
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(requestedPaths).toEqual(["src/a.ts", "src/b.ts"]);

    // When reqB1 finishes, lifecycle 2 drains its own pending fetch with "src/b.ts".
    await act(async () => {
      reqB1.resolve({ operations: [] });
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(requestedPaths).toEqual(["src/a.ts", "src/b.ts", "src/b.ts"]);

    await act(async () => {
      reqB2.resolve({ operations: [] });
      await Promise.resolve();
    });
  });

  test("registers disposable addAction without duplicating in StrictMode and safely cleans up disposed editors", () => {
    const editor = createFakeEditor();
    const { unmount } = render(
      <StrictMode>
        <Harness
          editor={editor as unknown as Monaco.editor.IStandaloneCodeEditor}
          relativePath="src/example.ts"
        />
      </StrictMode>,
    );

    // Context key created once per editor instance via WeakMap, and addCommand is no longer used.
    expect(editor.createContextKey).toHaveBeenCalledTimes(1);
    expect(editor.addCommand).not.toHaveBeenCalled();
    expect(editor.addAction).toHaveBeenCalledTimes(2);
    expect(editor.activeActions.size).toBe(1);

    // Simulate synchronous Monaco disposal before React passive cleanup runs.
    editor.model = null;
    editor.contextKey.set.mockImplementation(() => {
      throw new Error("Context key mutated after disposal");
    });

    expect(() => unmount()).not.toThrow();
    expect(editor.activeActions.size).toBe(0);
  });
});
