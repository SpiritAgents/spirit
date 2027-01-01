/** @vitest-environment jsdom */

import "../components/setup";

import { act, renderHook, waitFor } from "@testing-library/react";
import type { KeyboardEvent as ReactKeyboardEvent, RefObject } from "react";
import { expect, test, vi } from "vitest";
import * as fileReferences from "@spiritagent/api/workspace-file-reference-query";

import { useComposerSuggestions } from "@/hooks/composer/use-composer-suggestions";
import type { DesktopRuntime } from "@/hooks/useDesktopRuntime";
import type { DesktopSnapshot } from "@spiritagent/api/types";
import {
  handleSuggestionKeyDown,
  type ComposerRichInputHandle,
  type RichSegment,
} from "@spiritagent/ui/composer";

function makeRuntimeStub(overrides: Partial<DesktopRuntime> = {}): DesktopRuntime {
  return {
    busyAction: null,
    sessions: [],
    forkSession: vi.fn(async () => true),
    sendMessage: vi.fn(async () => true),
    primeWorkspaceFileReferenceIndex: vi.fn(async () => {}),
    getWorkspaceFileReferenceIndex: vi.fn(async () => ({
      ready: true,
      files: [],
      truncated: false,
    })),
    statHostTextFile: vi.fn(async () => null),
    setAppearance: vi.fn(),
    setLocale: vi.fn(),
    ...overrides,
  } as unknown as DesktopRuntime;
}

function makeSnapshot(overrides: Partial<DesktopSnapshot> = {}): DesktopSnapshot {
  return {
    workspaceRoot: "/workspace",
    workspaceBinding: "project",
    skillsList: [],
    extensionSkills: [],
    conversation: {
      sessionId: "session-1",
      messages: [],
      isBusy: false,
      approvalLevel: "default",
    },
    ...overrides,
  } as unknown as DesktopSnapshot;
}

function makeRichInputRef() {
  const handle: Partial<ComposerRichInputHandle> = {
    focus: vi.fn(),
    removeSkillSlashQuery: vi.fn(),
    replaceSkillSlashQuery: vi.fn(),
    insertSkillChip: vi.fn(),
    insertWorkspaceFileReference: vi.fn(),
    insertSessionReference: vi.fn(),
  };
  return {
    ref: {
      current: handle as ComposerRichInputHandle,
    } as RefObject<ComposerRichInputHandle | null>,
    handle,
  };
}

function makeKeyEvent(
  key: string,
  options: { isComposing?: boolean; keyCode?: number; nativeKeyCode?: number } = {},
) {
  const preventDefault = vi.fn();
  const event = {
    key,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    keyCode: options.keyCode ?? 0,
    preventDefault,
    nativeEvent: {
      isComposing: options.isComposing ?? false,
      keyCode: options.nativeKeyCode ?? options.keyCode ?? 0,
    },
  } as unknown as ReactKeyboardEvent<HTMLTextAreaElement>;
  return { event, preventDefault };
}

test("slash autocomplete ignores Enter and navigation keys during IME composition", async () => {
  const runtime = makeRuntimeStub();
  const snapshot = makeSnapshot();
  const { ref, handle } = makeRichInputRef();
  const segments: RichSegment[] = [{ kind: "text", value: "/co" }];

  const { result } = renderHook(() =>
    useComposerSuggestions({
      runtime,
      snapshot,
      composerSegments: segments,
      composerText: "/co",
      setComposerSegments: vi.fn(),
      setComposerText: vi.fn(),
      getLiveComposerSegments: () => segments,
      composerRichInputRef: ref,
      resetComposerAfterSend: vi.fn(),
      ensureConversationSurface: vi.fn(),
      handleNewThread: vi.fn(),
    }),
  );

  act(() => {
    result.current.setComposerCursorCodeUnits(3);
  });

  expect(result.current.suggestionMenu?.items.length).toBeGreaterThan(0);

  const composingEnter = makeKeyEvent("Enter", { isComposing: true });
  act(() => {
    handleSuggestionKeyDown(composingEnter.event, result.current.suggestionMenu);
  });
  expect(composingEnter.preventDefault).not.toHaveBeenCalled();
  expect(handle.insertSkillChip).not.toHaveBeenCalled();

  const keyCode229Enter = makeKeyEvent("Enter", { keyCode: 229 });
  act(() => {
    handleSuggestionKeyDown(keyCode229Enter.event, result.current.suggestionMenu);
  });
  expect(keyCode229Enter.preventDefault).not.toHaveBeenCalled();
  expect(handle.insertSkillChip).not.toHaveBeenCalled();

  const composingEscape = makeKeyEvent("Escape", { isComposing: true });
  act(() => {
    handleSuggestionKeyDown(composingEscape.event, result.current.suggestionMenu);
  });
  expect(composingEscape.preventDefault).not.toHaveBeenCalled();
  expect(result.current.suggestionMenu).toBeDefined();

  const committedEnter = makeKeyEvent("Enter");
  act(() => {
    handleSuggestionKeyDown(committedEnter.event, result.current.suggestionMenu);
  });
  expect(committedEnter.preventDefault).toHaveBeenCalledOnce();
  await Promise.resolve();
  expect(handle.insertSkillChip).toHaveBeenCalledWith("/compact", {
    query: { start: 0, end: 3, raw: "/co" },
  });
});

test("mention (@) autocomplete ignores Enter and navigation keys during IME composition", async () => {
  const runtime = makeRuntimeStub({
    getWorkspaceFileReferenceIndex: vi.fn(async () => ({
      ready: true,
      files: ["src/app.ts"],
      truncated: false,
    })),
  });
  const snapshot = makeSnapshot();
  const { ref, handle } = makeRichInputRef();
  const segments: RichSegment[] = [{ kind: "text", value: "@app" }];

  const { result } = renderHook(() =>
    useComposerSuggestions({
      runtime,
      snapshot,
      composerSegments: segments,
      composerText: "@app",
      setComposerSegments: vi.fn(),
      setComposerText: vi.fn(),
      getLiveComposerSegments: () => segments,
      composerRichInputRef: ref,
      resetComposerAfterSend: vi.fn(),
      ensureConversationSurface: vi.fn(),
      handleNewThread: vi.fn(),
    }),
  );

  act(() => {
    result.current.setComposerCursorCodeUnits(4);
  });

  await waitFor(() => {
    expect(result.current.suggestionMenu!.items.length).toBeGreaterThan(0);
  });

  const composingEnter = makeKeyEvent("Enter", { isComposing: true });
  act(() => {
    handleSuggestionKeyDown(composingEnter.event, result.current.suggestionMenu);
  });
  expect(composingEnter.preventDefault).not.toHaveBeenCalled();
  expect(handle.insertWorkspaceFileReference).not.toHaveBeenCalled();

  const keyCode229Enter = makeKeyEvent("Enter", { nativeKeyCode: 229 });
  act(() => {
    handleSuggestionKeyDown(keyCode229Enter.event, result.current.suggestionMenu);
  });
  expect(keyCode229Enter.preventDefault).not.toHaveBeenCalled();
  expect(handle.insertWorkspaceFileReference).not.toHaveBeenCalled();

  const composingTab = makeKeyEvent("Tab", { isComposing: true });
  act(() => {
    handleSuggestionKeyDown(composingTab.event, result.current.suggestionMenu);
  });
  expect(composingTab.preventDefault).not.toHaveBeenCalled();
  expect(handle.insertWorkspaceFileReference).not.toHaveBeenCalled();

  const committedEnter = makeKeyEvent("Enter");
  act(() => {
    handleSuggestionKeyDown(committedEnter.event, result.current.suggestionMenu);
  });
  expect(committedEnter.preventDefault).toHaveBeenCalledOnce();
  expect(handle.insertWorkspaceFileReference).toHaveBeenCalledOnce();
});

test("derives selection without extra renders during streaming and typing", async () => {
  const runtime = makeRuntimeStub({
    getWorkspaceFileReferenceIndex: vi.fn(async () => ({
      ready: true,
      files: ["src/app.ts", "src/app-shell.ts"],
      truncated: false,
    })),
    sessions: [
      {
        sessionId: "other-1",
        displayName: "Other Thread",
        modifiedAtUnixMs: 1000,
        workspaceRoot: "/workspace",
        transcriptPath: "/tmp/other-1.jsonl",
      },
    ],
  });
  const baseSnapshot = makeSnapshot({ workspaceRoot: "/workspace-suggestions-perf" });
  const { ref } = makeRichInputRef();
  const setComposerSegments = vi.fn();
  const setComposerText = vi.fn();
  const resetComposerAfterSend = vi.fn();
  const ensureConversationSurface = vi.fn();
  const handleNewThread = vi.fn();

  let renders = 0;
  const { result, rerender } = renderHook(
    ({
      text,
      segments,
      snapshot,
    }: {
      text: string;
      segments: RichSegment[];
      snapshot: DesktopSnapshot;
    }) => {
      renders += 1;
      return useComposerSuggestions({
        runtime,
        snapshot,
        composerSegments: segments,
        composerText: text,
        setComposerSegments,
        setComposerText,
        getLiveComposerSegments: () => segments,
        composerRichInputRef: ref,
        resetComposerAfterSend,
        ensureConversationSurface,
        handleNewThread,
      });
    },
    {
      initialProps: {
        text: "",
        segments: [{ kind: "text", value: "" }] as RichSegment[],
        snapshot: baseSnapshot,
      },
    },
  );

  await act(async () => {
    await Promise.resolve();
  });

  renders = 0;
  for (let i = 0; i < 5; i += 1) {
    rerender({
      text: "",
      segments: [{ kind: "text", value: "" }],
      snapshot: makeSnapshot({
        workspaceRoot: "/workspace-suggestions-perf",
        conversation: {
          ...baseSnapshot.conversation,
          messages: [{ id: 1, role: "assistant", content: `delta ${i}`, pending: true }],
        },
      }),
    });
  }
  expect(renders).toBe(5);

  // Typing "@src/app" one step at a time should execute exactly 1 render per step (no render-time setState cascade).
  const steps = ["@", "@s", "@sr", "@src", "@src/", "@src/a", "@src/ap", "@src/app"];
  renders = 0;
  for (const step of steps) {
    const segments: RichSegment[] = [{ kind: "text", value: step }];
    act(() => {
      result.current.setComposerCursorCodeUnits(step.length);
      rerender({ text: step, segments, snapshot: baseSnapshot });
    });
  }
  expect(renders).toBe(steps.length);
  expect(result.current.suggestionMenu?.selectedIndex).toBe(0);

  // ArrowDown advances selection and typing another character resets effective selection to 0 cleanly.
  act(() => {
    handleSuggestionKeyDown(makeKeyEvent("ArrowDown").event, result.current.suggestionMenu);
  });
  expect(result.current.suggestionMenu?.selectedIndex).toBe(1);

  const nextSegments: RichSegment[] = [{ kind: "text", value: "@src/app." }];
  act(() => {
    result.current.setComposerCursorCodeUnits(9);
    rerender({ text: "@src/app.", segments: nextSegments, snapshot: baseSnapshot });
  });
  expect(result.current.suggestionMenu?.selectedIndex).toBe(0);

  // When the stored index becomes out of bounds (e.g., list shrinks or reset to -1),
  // ArrowUp/ArrowDown immediately move from the clamped effective index (0) without getting stuck.
  const atSegments: RichSegment[] = [{ kind: "text", value: "@src/" }];
  act(() => {
    result.current.setComposerCursorCodeUnits(5);
    rerender({ text: "@src/", segments: atSegments, snapshot: baseSnapshot });
  });
  act(() => {
    result.current.suggestionMenu!.onSelectedIndexChange(99);
  });
  expect(result.current.suggestionMenu?.selectedIndex).toBe(0);
  act(() => {
    handleSuggestionKeyDown(makeKeyEvent("ArrowUp").event, result.current.suggestionMenu);
  });
  expect(result.current.suggestionMenu?.selectedIndex).toBe(
    result.current.suggestionMenu!.items.length - 1,
  );

  act(() => {
    result.current.suggestionMenu!.onSelectedIndexChange(-1);
  });
  expect(result.current.suggestionMenu?.selectedIndex).toBe(0);
  act(() => {
    handleSuggestionKeyDown(makeKeyEvent("ArrowDown").event, result.current.suggestionMenu);
  });
  expect(result.current.suggestionMenu?.selectedIndex).toBe(1);
});

test("thread navigation steps back before dismissing and commits the chosen session identity", () => {
  const session = {
    sessionId: "thread-2",
    displayName: "Review",
    transcriptPath: "/threads/review.jsonl",
    modifiedAtUnixMs: 1000,
    workspaceRoot: "/workspace",
  };
  const runtime = makeRuntimeStub({ sessions: [session] });
  const snapshot = makeSnapshot({ workspaceBinding: "none", workspaceRoot: "" });
  const { ref, handle } = makeRichInputRef();
  const segments: RichSegment[] = [{ kind: "text", value: "@" }];
  const { result } = renderHook(() =>
    useComposerSuggestions({
      runtime,
      snapshot,
      composerSegments: segments,
      composerText: "@",
      setComposerSegments: vi.fn(),
      setComposerText: vi.fn(),
      getLiveComposerSegments: () => segments,
      composerRichInputRef: ref,
      resetComposerAfterSend: vi.fn(),
      ensureConversationSurface: vi.fn(),
      handleNewThread: vi.fn(),
    }),
  );
  const press = (key: string) =>
    act(() => {
      const event = makeKeyEvent(key);
      handleSuggestionKeyDown(event.event, result.current.suggestionMenu);
      expect(event.preventDefault).toHaveBeenCalledOnce();
    });
  press("Enter");
  expect(result.current.suggestionMenu?.items.map((item) => item.kind)).toEqual([
    "back",
    "session",
  ]);
  press("Escape");
  expect(result.current.suggestionMenu?.items.map((item) => item.kind)).toEqual(["sessions-entry"]);
  press("Enter");
  press("Enter");
  expect(handle.insertSessionReference).toHaveBeenCalledWith(
    { sessionId: session.sessionId, path: session.transcriptPath, title: session.displayName },
    { start: 0, end: 1, raw: "@" },
  );
  press("Escape");
  expect(result.current.suggestionMenu).toBeUndefined();
});

test("thread search skips file matching until returning to the edited mention", async () => {
  const runtime = makeRuntimeStub({
    getWorkspaceFileReferenceIndex: async () => ({
      ready: true,
      files: ["docs/review.md"],
      truncated: false,
    }),
    sessions: [
      {
        sessionId: "review",
        displayName: "Review",
        transcriptPath: "/threads/review.jsonl",
        modifiedAtUnixMs: 1000,
        workspaceRoot: "/workspace",
      },
    ],
  });
  const snapshot = makeSnapshot({ workspaceRoot: "/workspace-thread-search" });
  const { ref, handle } = makeRichInputRef();
  const { result, rerender } = renderHook(
    (text: string) => {
      const segments: RichSegment[] = [{ kind: "text", value: text }];
      return useComposerSuggestions({
        runtime,
        snapshot,
        composerSegments: segments,
        composerText: text,
        setComposerSegments: vi.fn(),
        setComposerText: vi.fn(),
        getLiveComposerSegments: () => segments,
        composerRichInputRef: ref,
        resetComposerAfterSend: vi.fn(),
        ensureConversationSurface: vi.fn(),
        handleNewThread: vi.fn(),
      });
    },
    { initialProps: "@" },
  );
  await waitFor(() => expect(result.current.workspaceFileIndex.ready).toBe(true));
  const menu = () => result.current.suggestionMenu!;
  act(() => menu().onSelect(menu().items.length - 1));
  const search = vi.spyOn(fileReferences, "computeWorkspaceFileReferenceSuggestions");
  try {
    act(() => {
      rerender("@review");
      result.current.setComposerCursorCodeUnits(7);
    });
    expect(menu().items.map((item) => item.kind)).toEqual(["back", "session"]);
    expect(search).not.toHaveBeenCalled();
    act(() => menu().onBack!());
    expect(menu().items.map((item) => item.kind)).toEqual(["file", "session"]);
    act(() => menu().onSelect(0));
    expect(handle.insertWorkspaceFileReference).toHaveBeenCalledWith("docs/review.md", {
      start: 0,
      end: 7,
      raw: "@review",
    });
  } finally {
    search.mockRestore();
  }
});

test("multiword menus follow matches at the caret without intercepting prose", async () => {
  const runtime = makeRuntimeStub({
    getWorkspaceFileReferenceIndex: vi.fn(async () => ({
      ready: true,
      files: ["docs/文件 一 1234.md"],
      truncated: false,
    })),
    sessions: [
      {
        sessionId: "other",
        displayName: "Design review notes",
        transcriptPath: "/threads/review.jsonl",
        modifiedAtUnixMs: 1000,
        workspaceRoot: "/workspace",
      },
    ],
  });
  const snapshot = makeSnapshot({ workspaceRoot: "/workspace-multiword" });
  const { ref, handle } = makeRichInputRef();
  const { result, rerender } = renderHook(
    (text: string) => {
      const segments: RichSegment[] = [{ kind: "text", value: text }];
      return useComposerSuggestions({
        runtime,
        snapshot,
        composerSegments: segments,
        composerText: text,
        setComposerSegments: vi.fn(),
        setComposerText: vi.fn(),
        getLiveComposerSegments: () => segments,
        composerRichInputRef: ref,
        resetComposerAfterSend: vi.fn(),
        ensureConversationSurface: vi.fn(),
        handleNewThread: vi.fn(),
      });
    },
    { initialProps: "" },
  );
  const edit = (text: string, cursor = text.length) => {
    act(() => {
      rerender(text);
      result.current.setComposerCursorCodeUnits(cursor);
    });
    return result.current.suggestionMenu;
  };

  const mention = "@文件  一 1234";
  edit(mention);
  await waitFor(() =>
    expect(result.current.suggestionMenu?.items).toEqual([
      { kind: "file", path: "docs/文件 一 1234.md" },
    ]),
  );
  const sentence = mention + " 5678";
  expect(edit(sentence)).toBeUndefined();
  const enter = makeKeyEvent("Enter");
  handleSuggestionKeyDown(enter.event, result.current.suggestionMenu);
  expect(enter.preventDefault).not.toHaveBeenCalled();
  expect(edit(sentence, mention.length)?.query).toBe(mention);
  act(() => result.current.suggestionMenu!.onSelect(0));
  expect(handle.insertWorkspaceFileReference).toHaveBeenCalledWith("docs/文件 一 1234.md", {
    start: 0,
    end: mention.length,
    raw: mention,
  });

  expect(edit("/no-match")?.items).toEqual([]);
  expect(edit("@no-match")?.items).toEqual([]);
  expect(edit("/ ")).toBeUndefined();
  expect(edit("/export  se")?.items[0]?.kind).toBe("export-session");
  expect(edit("/export  se more")).toBeUndefined();
  expect(edit("/export  se")?.items[0]?.kind).toBe("export-session");
  expect(edit("/export，Okay")).toBeUndefined();

  const root = edit("@")!;
  act(() => root.onSelect(root.items.length - 1));
  expect(edit("@Design  review n")?.items.map((item) => item.kind)).toEqual(["back", "session"]);
  expect(edit("@Design review nothing")).toBeUndefined();
  expect(edit("@Design review")?.items.map((item) => item.kind)).toEqual(["back", "session"]);
  expect(edit("@Design review nothing @文件")?.items[0]?.kind).toBe("file");
});
