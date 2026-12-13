/** @vitest-environment jsdom */

import "../components/setup";

import { act, renderHook } from "@testing-library/react";
import type { RefObject } from "react";
import type { TFunction } from "i18next";
import { expect, test, vi } from "vitest";

import { useComposerSuggestions } from "@/hooks/composer/use-composer-suggestions";
import type { DesktopRuntime } from "@/hooks/useDesktopRuntime";
import type { DesktopSnapshot } from "@spiritagent/api/types";
import type { ComposerRichInputHandle } from "@spiritagent/ui/composer";

function makeRuntimeStub(): DesktopRuntime {
  return {
    busyAction: null,
    sessions: [],
    setLoopEnabled: vi.fn(async () => true),
    saveSettingsPatch: vi.fn(async () => true),
    setAgentModeChipDismissed: vi.fn(),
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
  } as unknown as DesktopRuntime;
}

function makeSnapshot(): DesktopSnapshot {
  return {
    workspaceRoot: "/workspace",
    workspaceBinding: "project",
    skillsList: [],
    extensionSkills: [],
    conversation: {
      sessionId: "sess-pane-2",
      messages: [
        { id: 1, role: "user", content: "Hello", pending: false },
        { id: 2, role: "assistant", content: "Reply", pending: false },
      ],
      isBusy: false,
      loopEnabled: false,
      approvalLevel: "default",
    },
  } as unknown as DesktopSnapshot;
}

function makeRichInputRef(): RefObject<ComposerRichInputHandle | null> {
  return {
    current: {
      focus: vi.fn(),
      removeSkillSlashQuery: vi.fn(),
      replaceSkillSlashQuery: vi.fn(),
      insertLoopChip: vi.fn(),
      insertPlanChip: vi.fn(),
      insertAskChip: vi.fn(),
      insertDebugChip: vi.fn(),
      insertWorkspaceFileReference: vi.fn(),
      insertSessionReference: vi.fn(),
    } as unknown as ComposerRichInputHandle,
  };
}

test("scopes /loop, /fork, /compact, and /export-session to paneSessionId when isolated", () => {
  const runtime = makeRuntimeStub();
  const snapshot = makeSnapshot();

  const { result } = renderHook(() =>
    useComposerSuggestions({
      runtime,
      snapshot,
      t: ((key: string) => key) as unknown as TFunction,
      activeSessionReadOnly: false,
      isPaneIsolated: true,
      paneSessionId: "sess-pane-2",
      composerSegments: [],
      composerText: "",
      setComposerSegments: vi.fn(),
      setComposerText: vi.fn(),
      getLiveComposerSegments: () => [],
      composerRichInputRef: makeRichInputRef(),
      resetComposerAfterSend: vi.fn(),
      ensureConversationSurface: vi.fn(),
      handleNewThread: vi.fn(),
    }),
  );

  act(() => {
    result.current.applySlashSuggestionItem({
      id: "loop",
      kind: "loop",
      alias: "/loop",
      name: "Loop",
    });
    result.current.applyForkSlash();
    result.current.runActionPaletteItem({
      id: "compact",
      kind: "compact",
      alias: "/compact",
      name: "Compact",
      group: "thread",
    });
    result.current.runActionPaletteItem({
      id: "export-session",
      kind: "export-session",
      alias: "/export-session",
      name: "Export Session",
      group: "thread",
    });
  });

  expect(runtime.setLoopEnabled).toHaveBeenCalledWith(true, "sess-pane-2");
  expect(runtime.forkSession).toHaveBeenCalledWith({ messageId: 2, sessionId: "sess-pane-2" });
  expect(runtime.sendMessage).toHaveBeenNthCalledWith(1, {
    text: "/compact",
    sessionId: "sess-pane-2",
  });
  expect(runtime.sendMessage).toHaveBeenNthCalledWith(2, {
    text: "/export-session",
    sessionId: "sess-pane-2",
  });
});

test("omits paneSessionId when pane is not isolated", () => {
  const runtime = makeRuntimeStub();
  const snapshot = makeSnapshot();

  const { result } = renderHook(() =>
    useComposerSuggestions({
      runtime,
      snapshot,
      t: ((key: string) => key) as unknown as TFunction,
      activeSessionReadOnly: false,
      isPaneIsolated: false,
      paneSessionId: "sess-pane-2",
      composerSegments: [],
      composerText: "",
      setComposerSegments: vi.fn(),
      setComposerText: vi.fn(),
      getLiveComposerSegments: () => [],
      composerRichInputRef: makeRichInputRef(),
      resetComposerAfterSend: vi.fn(),
      ensureConversationSurface: vi.fn(),
      handleNewThread: vi.fn(),
    }),
  );

  act(() => {
    result.current.applySlashSuggestionItem({
      id: "loop",
      kind: "loop",
      alias: "/loop",
      name: "Loop",
    });
    result.current.applyForkSlash();
    result.current.runActionPaletteItem({
      id: "compact",
      kind: "compact",
      alias: "/compact",
      name: "Compact",
      group: "thread",
    });
  });

  expect(runtime.setLoopEnabled).toHaveBeenCalledWith(true, undefined);
  expect(runtime.forkSession).toHaveBeenCalledWith({ messageId: 2 });
  expect(runtime.sendMessage).toHaveBeenCalledWith({ text: "/compact" });
});
