/** @vitest-environment jsdom */

import "../components/setup";

import { act, cleanup, render } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import {
  composerAttachmentViewFromPath,
  emptySegments,
  syncSegmentsFromExternalValue,
  type ComposerLocalFileAttachmentView,
} from "@spiritagent/ui/composer";
import { useComposerDraftState } from "@/hooks/composer/use-composer-draft-state";
import type { DesktopRuntime } from "@/hooks/useDesktopRuntime";
import {
  buildPaneComposerDraftKey,
  COMPOSER_DRAFT_STORAGE_KEY,
  readComposerDraft,
  writeComposerDraft,
} from "@/lib/composer-draft-store";
import type { DesktopSnapshot } from "@spiritagent/api/types";

function createMockRuntime(
  mainAttachments: ComposerLocalFileAttachmentView[] = [],
): DesktopRuntime {
  return {
    composerSegments: emptySegments(),
    setComposerSegments: vi.fn(),
    composerLocalFileAttachments: mainAttachments,
    setComposerLocalFileAttachments: vi.fn(),
    composerDraftStore: undefined,
    readLocalImagePreviewDataUrl: vi.fn(async () => null),
    settings: {
      agentMode: "agent",
    },
  } as unknown as DesktopRuntime;
}

function createSnapshot(sessionId: string): DesktopSnapshot {
  return {
    activeSession: { sessionId },
    conversation: {
      messages: [],
      loopEnabled: false,
    },
  } as unknown as DesktopSnapshot;
}

beforeEach(() => {
  localStorage.clear();
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("useComposerDraftState isolated split pane draft lifecycle", () => {
  test("recovers existing draft synchronously in StrictMode without wiping localStorage or bleeding main-pane attachments", () => {
    const paneKey = buildPaneComposerDraftKey("session-a");
    writeComposerDraft(paneKey, {
      segments: syncSegmentsFromExternalValue(emptySegments(), "Persisted pane draft"),
      localFilePaths: ["/workspace/pane-file.png"],
    });

    const mainAttachments = [composerAttachmentViewFromPath("/workspace/main-only.png")];
    const runtime = createMockRuntime(mainAttachments);
    const renderObservations: Array<{ text: string; attachmentPaths: string[] }> = [];
    const setItemSpy = vi.spyOn(Storage.prototype, "setItem");

    function Harness({
      paneSessionId,
      snapshot,
    }: {
      paneSessionId: string;
      snapshot: DesktopSnapshot | null;
    }) {
      const state = useComposerDraftState({
        runtime,
        snapshot,
        pendingQuestions: null,
        paneSessionId,
        subscribeComposerDraft: true,
      });
      renderObservations.push({
        text: state.composerText,
        attachmentPaths: state.composerLocalFileAttachments.map((item) => item.path),
      });
      return null;
    }

    const { unmount } = render(
      <StrictMode>
        <Harness paneSessionId="session-a" snapshot={createSnapshot("session-a")} />
      </StrictMode>,
    );

    // Every render — including the very first mount render — must see the recovered pane draft
    // and never flash an empty draft or main-pane attachments.
    expect(renderObservations.length).toBeGreaterThan(0);
    for (const entry of renderObservations) {
      expect(entry.text).toBe("Persisted pane draft");
      expect(entry.attachmentPaths).toEqual(["/workspace/pane-file.png"]);
    }

    // StrictMode simulated unmount must NOT have wiped or written to localStorage.
    expect(setItemSpy).not.toHaveBeenCalled();
    expect(readComposerDraft(paneKey)?.text).toBe("Persisted pane draft");

    // Unmounting without edits must also perform zero writes.
    unmount();
    expect(setItemSpy).not.toHaveBeenCalled();
    expect(readComposerDraft(paneKey)?.text).toBe("Persisted pane draft");
  });

  test("flushes edited draft exactly once on unmount and does not double-write", () => {
    const paneKey = buildPaneComposerDraftKey("session-edit");
    const runtime = createMockRuntime();
    let latestState: ReturnType<typeof useComposerDraftState> | null = null;

    function Harness() {
      latestState = useComposerDraftState({
        runtime,
        snapshot: createSnapshot("session-edit"),
        pendingQuestions: null,
        paneSessionId: "session-edit",
        subscribeComposerDraft: true,
      });
      return null;
    }

    const { unmount } = render(<Harness />);
    const setItemSpy = vi.spyOn(Storage.prototype, "setItem");

    act(() => {
      latestState!.setComposerText("Unsaved edit before unmount");
    });

    // Debounce has not fired yet.
    expect(setItemSpy).not.toHaveBeenCalled();

    unmount();

    // Unmount flushes the pending write exactly once (not twice).
    const draftWrites = setItemSpy.mock.calls.filter(
      ([storageKey]) => storageKey === COMPOSER_DRAFT_STORAGE_KEY,
    );
    expect(draftWrites).toHaveLength(1);
    expect(readComposerDraft(paneKey)?.text).toBe("Unsaved edit before unmount");
  });

  test("switching pane draft key flushes previous pane edits once and loads target pane draft without overwriting it", () => {
    const keyA = buildPaneComposerDraftKey("session-a");
    const keyB = buildPaneComposerDraftKey("session-b");
    writeComposerDraft(keyA, {
      segments: syncSegmentsFromExternalValue(emptySegments(), "Initial A"),
      localFilePaths: [],
    });
    writeComposerDraft(keyB, {
      segments: syncSegmentsFromExternalValue(emptySegments(), "Existing B"),
      localFilePaths: [],
    });

    const runtime = createMockRuntime();
    let latestState: ReturnType<typeof useComposerDraftState> | null = null;
    const observedByPane: Array<{ paneSessionId: string; text: string }> = [];

    function Harness({ paneSessionId }: { paneSessionId: string }) {
      latestState = useComposerDraftState({
        runtime,
        snapshot: createSnapshot(paneSessionId),
        pendingQuestions: null,
        paneSessionId,
        subscribeComposerDraft: true,
      });
      observedByPane.push({ paneSessionId, text: latestState.composerText });
      return null;
    }

    const { rerender, unmount } = render(<Harness paneSessionId="session-a" />);
    expect(latestState!.composerText).toBe("Initial A");

    const setItemSpy = vi.spyOn(Storage.prototype, "setItem");
    act(() => {
      latestState!.setComposerText("Updated A");
    });

    // Switch to session-b before the 400ms debounce timer fires.
    rerender(<Harness paneSessionId="session-b" />);

    expect(latestState!.composerText).toBe("Existing B");
    // Session B must never render Session A's text on the transition frame.
    const sessionBObservations = observedByPane.filter((o) => o.paneSessionId === "session-b");
    expect(sessionBObservations.length).toBeGreaterThan(0);
    for (const observation of sessionBObservations) {
      expect(observation.text).toBe("Existing B");
    }

    // Pending edit for session-a flushed once; session-b untouched in storage.
    const writesAfterSwitch = setItemSpy.mock.calls.filter(
      ([storageKey]) => storageKey === COMPOSER_DRAFT_STORAGE_KEY,
    );
    expect(writesAfterSwitch).toHaveLength(1);
    expect(readComposerDraft(keyA)?.text).toBe("Updated A");
    expect(readComposerDraft(keyB)?.text).toBe("Existing B");

    // Advancing past debounce and unmounting must not overwrite session-b.
    act(() => {
      vi.advanceTimersByTime(500);
    });
    unmount();
    expect(readComposerDraft(keyB)?.text).toBe("Existing B");
  });

  test("late snapshot arrival does not overwrite user edits made while snapshot was null", () => {
    // A session-level fallback draft exists for session-late.
    writeComposerDraft("session-late", {
      segments: syncSegmentsFromExternalValue(emptySegments(), "Fallback session draft"),
      localFilePaths: [],
    });

    const runtime = createMockRuntime();
    let latestState: ReturnType<typeof useComposerDraftState> | null = null;

    function Harness({ snapshot }: { snapshot: DesktopSnapshot | null }) {
      latestState = useComposerDraftState({
        runtime,
        snapshot,
        pendingQuestions: null,
        paneSessionId: "session-late",
        subscribeComposerDraft: true,
      });
      return null;
    }

    // Mount before snapshot arrives; fallback session draft resolves immediately using paneSessionId.
    const { rerender } = render(<Harness snapshot={null} />);
    expect(latestState!.composerText).toBe("Fallback session draft");

    // User edits the composer before snapshot arrives.
    act(() => {
      latestState!.setComposerText("User inserted quote");
    });
    expect(latestState!.composerText).toBe("User inserted quote");

    // Snapshot arrives with activeSession.sessionId = "session-late".
    rerender(<Harness snapshot={createSnapshot("session-late")} />);
    expect(latestState!.composerText).toBe("User inserted quote");
  });

  test("backfilling previewDataUrl without changing attachment paths does not schedule localStorage writes", () => {
    const paneKey = buildPaneComposerDraftKey("session-preview");
    writeComposerDraft(paneKey, {
      segments: syncSegmentsFromExternalValue(emptySegments(), "With image"),
      localFilePaths: ["/workspace/sample.png"],
    });

    const runtime = createMockRuntime();
    let latestState: ReturnType<typeof useComposerDraftState> | null = null;

    function Harness() {
      latestState = useComposerDraftState({
        runtime,
        snapshot: createSnapshot("session-preview"),
        pendingQuestions: null,
        paneSessionId: "session-preview",
        subscribeComposerDraft: true,
      });
      return null;
    }

    const { unmount } = render(<Harness />);
    const setItemSpy = vi.spyOn(Storage.prototype, "setItem");

    act(() => {
      latestState!.setComposerLocalFileAttachments((current) =>
        current.map((item) => ({ ...item, previewDataUrl: "data:image/png;base64,AAA" })),
      );
    });

    act(() => {
      vi.advanceTimersByTime(500);
    });
    unmount();

    expect(setItemSpy).not.toHaveBeenCalled();
  });
});
