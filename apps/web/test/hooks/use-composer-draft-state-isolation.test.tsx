/** @vitest-environment jsdom */

import "../components/setup";

import { act, cleanup, render, renderHook } from "@testing-library/react";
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

function createMockRuntime(
  mainAttachments: ComposerLocalFileAttachmentView[] = [],
): DesktopRuntime {
  return {
    composerSegments: emptySegments(),
    setComposerSegments: vi.fn(),
    composerLocalFileAttachments: mainAttachments,
    setComposerLocalFileAttachments: vi.fn(),
    composerDraftStore: undefined,
    clearSharedComposerDraft: vi.fn(),
    readLocalImagePreviewDataUrl: vi.fn(async () => null),
  } as unknown as DesktopRuntime;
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

    function Harness({ paneSessionId }: { paneSessionId: string }) {
      const state = useComposerDraftState({
        runtime,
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
        <Harness paneSessionId="session-a" />
      </StrictMode>,
    );

    expect(renderObservations.length).toBeGreaterThan(0);
    for (const entry of renderObservations) {
      expect(entry.text).toBe("Persisted pane draft");
      expect(entry.attachmentPaths).toEqual(["/workspace/pane-file.png"]);
    }

    expect(setItemSpy).not.toHaveBeenCalled();
    expect(readComposerDraft(paneKey)?.text).toBe("Persisted pane draft");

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

    expect(setItemSpy).not.toHaveBeenCalled();

    unmount();

    const draftWrites = setItemSpy.mock.calls.filter(
      ([storageKey]) => storageKey === COMPOSER_DRAFT_STORAGE_KEY,
    );
    expect(draftWrites).toHaveLength(1);
    expect(readComposerDraft(paneKey)?.text).toBe("Unsaved edit before unmount");
  });

  test.each([undefined, "Second message"])(
    "a late submit preserves new pane edits and any later draft in the previous pane (%s)",
    (laterEdit) => {
      const runtime = createMockRuntime();
      const { result, rerender, unmount } = renderHook(
        (paneSessionId: string) =>
          useComposerDraftState({
            runtime,
            pendingQuestions: null,
            paneSessionId,
            subscribeComposerDraft: true,
          }),
        { initialProps: "sent" },
      );
      act(() => result.current.setComposerText("Send this"));
      const confirmSent = result.current.resetComposerAfterSend;
      rerender("new-draft");
      act(() => result.current.setComposerText("Keep this"));
      if (laterEdit) {
        writeComposerDraft(buildPaneComposerDraftKey("sent"), {
          segments: syncSegmentsFromExternalValue(emptySegments(), laterEdit),
          localFilePaths: [],
        });
      }
      act(confirmSent);
      expect(result.current.composerText).toBe("Keep this");
      unmount();
      expect(readComposerDraft(buildPaneComposerDraftKey("new-draft"))?.text).toBe("Keep this");
      expect(readComposerDraft(buildPaneComposerDraftKey("sent"))?.text).toBe(laterEdit);
    },
  );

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
    const sessionBObservations = observedByPane.filter((o) => o.paneSessionId === "session-b");
    expect(sessionBObservations.length).toBeGreaterThan(0);
    for (const observation of sessionBObservations) {
      expect(observation.text).toBe("Existing B");
    }

    const writesAfterSwitch = setItemSpy.mock.calls.filter(
      ([storageKey]) => storageKey === COMPOSER_DRAFT_STORAGE_KEY,
    );
    expect(writesAfterSwitch).toHaveLength(1);
    expect(readComposerDraft(keyA)?.text).toBe("Updated A");
    expect(readComposerDraft(keyB)?.text).toBe("Existing B");

    act(() => {
      vi.advanceTimersByTime(500);
    });
    unmount();
    expect(readComposerDraft(keyB)?.text).toBe("Existing B");
  });

  test("only the pane displaying an inherited image requests its preview", async () => {
    const path = "/workspace/shared.png";
    const preview = "data:image/png;base64,SHARED";
    writeComposerDraft("session", { segments: emptySegments(), localFilePaths: [path] });
    const runtime = createMockRuntime([composerAttachmentViewFromPath(path)]);
    vi.mocked(runtime.readLocalImagePreviewDataUrl).mockResolvedValue(preview);
    const { result } = renderHook(() => ({
      shell: useComposerDraftState({
        runtime,
        pendingQuestions: null,
        subscribeComposerDraft: false,
      }),
      pane: useComposerDraftState({
        runtime,
        pendingQuestions: null,
        paneSessionId: "session",
        subscribeComposerDraft: true,
      }),
    }));
    await act(async () => {});

    expect(runtime.readLocalImagePreviewDataUrl).toHaveBeenCalledExactlyOnceWith(path);
    expect(result.current.pane.composerLocalFileAttachments[0]?.previewDataUrl).toBe(preview);
    expect(result.current.shell.composerLocalFileAttachments[0]?.path).toBe(path);
    expect(result.current.shell.composerHasPayload).toBe(true);
    expect(runtime.setComposerLocalFileAttachments).not.toHaveBeenCalled();
  });

  test("a shared composer discards a pending preview when it stops displaying the draft", async () => {
    const path = "/workspace/draft.png";
    const pending = Promise.withResolvers<string | null>();
    const runtime = createMockRuntime([composerAttachmentViewFromPath(path)]);
    vi.mocked(runtime.readLocalImagePreviewDataUrl)
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValueOnce("data:image/png;base64,NEW");
    const { rerender } = renderHook(
      (visible) =>
        useComposerDraftState({ runtime, pendingQuestions: null, subscribeComposerDraft: visible }),
      { initialProps: true },
    );
    rerender(false);
    await act(async () => pending.resolve("data:image/png;base64,OLD"));
    expect(runtime.setComposerLocalFileAttachments).not.toHaveBeenCalled();

    rerender(true);
    await act(async () => {});
    expect(runtime.readLocalImagePreviewDataUrl).toHaveBeenCalledTimes(2);
    expect(runtime.setComposerLocalFileAttachments).toHaveBeenCalledOnce();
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
