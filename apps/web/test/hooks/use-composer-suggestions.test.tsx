/** @vitest-environment jsdom */

import "../components/setup";

import { act, renderHook, waitFor } from "@testing-library/react";
import type { KeyboardEvent as ReactKeyboardEvent, RefObject } from "react";
import { expect, test, vi } from "vitest";

import { useComposerSuggestions } from "@/hooks/composer/use-composer-suggestions";
import type { DesktopRuntime } from "@/hooks/useDesktopRuntime";
import type { DesktopSnapshot } from "@spiritagent/api/types";
import type { ComposerRichInputHandle, RichSegment } from "@spiritagent/ui/composer";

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
    runWorkspaceTask: vi.fn(async () => true),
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
      activeSessionReadOnly: false,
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

  expect(result.current.slashSuggestions.length).toBeGreaterThan(0);

  const composingEnter = makeKeyEvent("Enter", { isComposing: true });
  act(() => {
    result.current.handleComposerSuggestionKeyDown(composingEnter.event);
  });
  expect(composingEnter.preventDefault).not.toHaveBeenCalled();
  expect(handle.removeSkillSlashQuery).not.toHaveBeenCalled();

  const keyCode229Enter = makeKeyEvent("Enter", { keyCode: 229 });
  act(() => {
    result.current.handleComposerSuggestionKeyDown(keyCode229Enter.event);
  });
  expect(keyCode229Enter.preventDefault).not.toHaveBeenCalled();
  expect(handle.removeSkillSlashQuery).not.toHaveBeenCalled();

  const composingEscape = makeKeyEvent("Escape", { isComposing: true });
  act(() => {
    result.current.handleComposerSuggestionKeyDown(composingEscape.event);
  });
  expect(composingEscape.preventDefault).not.toHaveBeenCalled();
  expect(result.current.slashQuery).toBeDefined();

  const committedEnter = makeKeyEvent("Enter");
  act(() => {
    result.current.handleComposerSuggestionKeyDown(committedEnter.event);
  });
  expect(committedEnter.preventDefault).toHaveBeenCalledOnce();
  await Promise.resolve();
  expect(handle.insertSkillChip).toHaveBeenCalledWith("/compact");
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
      activeSessionReadOnly: false,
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
    expect(result.current.atReferenceMenuItems.length).toBeGreaterThan(0);
  });

  const composingEnter = makeKeyEvent("Enter", { isComposing: true });
  act(() => {
    result.current.handleComposerSuggestionKeyDown(composingEnter.event);
  });
  expect(composingEnter.preventDefault).not.toHaveBeenCalled();
  expect(handle.insertWorkspaceFileReference).not.toHaveBeenCalled();

  const keyCode229Enter = makeKeyEvent("Enter", { nativeKeyCode: 229 });
  act(() => {
    result.current.handleComposerSuggestionKeyDown(keyCode229Enter.event);
  });
  expect(keyCode229Enter.preventDefault).not.toHaveBeenCalled();
  expect(handle.insertWorkspaceFileReference).not.toHaveBeenCalled();

  const composingTab = makeKeyEvent("Tab", { isComposing: true });
  act(() => {
    result.current.handleComposerSuggestionKeyDown(composingTab.event);
  });
  expect(composingTab.preventDefault).not.toHaveBeenCalled();
  expect(handle.insertWorkspaceFileReference).not.toHaveBeenCalled();

  const committedEnter = makeKeyEvent("Enter");
  act(() => {
    result.current.handleComposerSuggestionKeyDown(committedEnter.event);
  });
  expect(committedEnter.preventDefault).toHaveBeenCalledOnce();
  expect(handle.insertWorkspaceFileReference).toHaveBeenCalledOnce();
});
