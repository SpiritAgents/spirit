/** @vitest-environment jsdom */

import "../components/setup";

import { act, cleanup, render } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";

import {
  composerAttachmentViewFromPath,
  rememberLocalFilePreviewDataUrl,
  type ComposerLocalFileAttachmentView,
} from "@spiritagent/ui/composer";
import { useLocalFileAttachmentPreviews } from "@/hooks/useLocalFileAttachmentPreviews";

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

afterEach(() => {
  cleanup();
});

describe("useLocalFileAttachmentPreviews", () => {
  test("does not storm-refetch when caller passes an inline setAttachments wrapper across re-renders", async () => {
    const deferred = createDeferred<string | null>();
    const reader = vi.fn(() => deferred.promise);
    let latestAttachments: ComposerLocalFileAttachmentView[] = [];

    function Harness({ tick }: { tick: number }) {
      const [attachments, setAttachments] = useState<ComposerLocalFileAttachmentView[]>(() => [
        composerAttachmentViewFromPath("/workspace/inline-test-1.png"),
      ]);
      latestAttachments = attachments;

      // Intentionally inline setter wrapper every render (like useMessageRewind).
      useLocalFileAttachmentPreviews(
        attachments,
        (update) => {
          setAttachments((current) => (typeof update === "function" ? update(current) : update));
        },
        reader,
      );

      return <div data-tick={tick} />;
    }

    const { rerender } = render(<Harness tick={0} />);
    expect(reader).toHaveBeenCalledTimes(1);

    // Re-render many times while request is in flight.
    for (let tick = 1; tick <= 5; tick += 1) {
      rerender(<Harness tick={tick} />);
    }
    expect(reader).toHaveBeenCalledTimes(1);

    await act(async () => {
      deferred.resolve("data:image/png;base64,INLINE");
      await deferred.promise;
    });

    expect(latestAttachments[0]?.previewDataUrl).toBe("data:image/png;base64,INLINE");
    expect(reader).toHaveBeenCalledTimes(1);
  });

  test("handles concurrent multi-image loads without re-fetching still-pending images when the first completes", async () => {
    const deferredA = createDeferred<string | null>();
    const deferredB = createDeferred<string | null>();
    const reader = vi.fn((filePath: string) => {
      if (filePath.endsWith("multi-a.png")) {
        return deferredA.promise;
      }
      return deferredB.promise;
    });
    let latestAttachments: ComposerLocalFileAttachmentView[] = [];

    function Harness() {
      const [attachments, setAttachments] = useState<ComposerLocalFileAttachmentView[]>(() => [
        composerAttachmentViewFromPath("/workspace/multi-a.png"),
        composerAttachmentViewFromPath("/workspace/multi-b.png"),
      ]);
      latestAttachments = attachments;
      useLocalFileAttachmentPreviews(attachments, setAttachments, reader);
      return null;
    }

    render(<Harness />);
    expect(reader).toHaveBeenCalledTimes(2);

    // First image finishes while second is still in-flight.
    await act(async () => {
      deferredA.resolve("data:image/png;base64,AAA");
      await deferredA.promise;
    });

    expect(latestAttachments[0]?.previewDataUrl).toBe("data:image/png;base64,AAA");
    expect(latestAttachments[1]?.previewDataUrl).toBeNull();
    // Second image must NOT be re-fetched when state updates for the first image.
    expect(reader).toHaveBeenCalledTimes(2);

    // Second image finishes and still populates its preview cleanly.
    await act(async () => {
      deferredB.resolve("data:image/png;base64,BBB");
      await deferredB.promise;
    });

    expect(latestAttachments[0]?.previewDataUrl).toBe("data:image/png;base64,AAA");
    expect(latestAttachments[1]?.previewDataUrl).toBe("data:image/png;base64,BBB");
    expect(reader).toHaveBeenCalledTimes(2);
  });

  test("does not re-fetch paths that resolved to null across sibling updates and re-renders", async () => {
    const deferredFail = createDeferred<string | null>();
    const deferredOk = createDeferred<string | null>();
    const reader = vi.fn((filePath: string) => {
      if (filePath.endsWith("null-fail.png")) {
        return deferredFail.promise;
      }
      return deferredOk.promise;
    });
    let setAttachmentsRef!: React.Dispatch<React.SetStateAction<ComposerLocalFileAttachmentView[]>>;

    function Harness({ tick }: { tick: number }) {
      const [attachments, setAttachments] = useState<ComposerLocalFileAttachmentView[]>(() => [
        composerAttachmentViewFromPath("/workspace/null-fail.png"),
        composerAttachmentViewFromPath("/workspace/null-sibling-ok.png"),
      ]);
      setAttachmentsRef = setAttachments;
      useLocalFileAttachmentPreviews(attachments, setAttachments, reader);
      return <div data-tick={tick} />;
    }

    const { rerender } = render(<Harness tick={0} />);
    expect(reader).toHaveBeenCalledTimes(2);

    await act(async () => {
      deferredFail.resolve(null);
      await deferredFail.promise;
    });

    await act(async () => {
      deferredOk.resolve("data:image/png;base64,OK");
      await deferredOk.promise;
    });

    rerender(<Harness tick={1} />);
    rerender(<Harness tick={2} />);

    // null-fail.png must only have been requested once, not retried on sibling update or rerender.
    expect(
      reader.mock.calls.filter(([filePath]) => filePath === "/workspace/null-fail.png"),
    ).toHaveLength(1);

    // Removing and re-attaching the previously failed path allows a fresh retry.
    act(() => {
      setAttachmentsRef((current) =>
        current.filter((item) => item.path !== "/workspace/null-fail.png"),
      );
    });
    act(() => {
      setAttachmentsRef((current) => [
        ...current,
        composerAttachmentViewFromPath("/workspace/null-fail.png"),
      ]);
    });

    expect(
      reader.mock.calls.filter(([filePath]) => filePath === "/workspace/null-fail.png"),
    ).toHaveLength(2);
  });

  test("retries preview load when an attachment is removed during an in-flight null or rejected fetch and then re-attached", async () => {
    const nullDeferred = createDeferred<string | null>();
    const rejectDeferred = createDeferred<string | null>();
    const retryNullDeferred = createDeferred<string | null>();
    const retryRejectDeferred = createDeferred<string | null>();

    let nullCalls = 0;
    let rejectCalls = 0;
    const reader = vi.fn((filePath: string) => {
      if (filePath.endsWith("remove-during-null.png")) {
        nullCalls += 1;
        return nullCalls === 1 ? nullDeferred.promise : retryNullDeferred.promise;
      }
      rejectCalls += 1;
      return rejectCalls === 1 ? rejectDeferred.promise : retryRejectDeferred.promise;
    });

    let latestAttachments: ComposerLocalFileAttachmentView[] = [];
    let setAttachmentsRef!: React.Dispatch<React.SetStateAction<ComposerLocalFileAttachmentView[]>>;

    function Harness() {
      const [attachments, setAttachments] = useState<ComposerLocalFileAttachmentView[]>(() => [
        composerAttachmentViewFromPath("/workspace/remove-during-null.png"),
        composerAttachmentViewFromPath("/workspace/remove-during-reject.png"),
      ]);
      latestAttachments = attachments;
      setAttachmentsRef = setAttachments;
      useLocalFileAttachmentPreviews(attachments, setAttachments, reader);
      return null;
    }

    render(<Harness />);
    expect(reader).toHaveBeenCalledTimes(2);

    // Remove both attachments while their initial preview reads are still in flight.
    act(() => {
      setAttachmentsRef([]);
    });

    // Both in-flight reads now fail (one resolves null, one rejects).
    await act(async () => {
      nullDeferred.resolve(null);
      rejectDeferred.reject(new Error("Transient read failure"));
      await Promise.allSettled([nullDeferred.promise, rejectDeferred.promise]);
    });

    // Re-attaching both paths must trigger fresh preview reads instead of being stuck in failedPathsRef.
    act(() => {
      setAttachmentsRef([
        composerAttachmentViewFromPath("/workspace/remove-during-null.png"),
        composerAttachmentViewFromPath("/workspace/remove-during-reject.png"),
      ]);
    });

    expect(nullCalls).toBe(2);
    expect(rejectCalls).toBe(2);

    await act(async () => {
      retryNullDeferred.resolve("data:image/png;base64,RETRY_NULL_OK");
      retryRejectDeferred.resolve("data:image/png;base64,RETRY_REJECT_OK");
      await Promise.all([retryNullDeferred.promise, retryRejectDeferred.promise]);
    });

    expect(latestAttachments.map((item) => item.previewDataUrl)).toEqual([
      "data:image/png;base64,RETRY_NULL_OK",
      "data:image/png;base64,RETRY_REJECT_OK",
    ]);
  });

  test("does not call setAttachments when an in-flight preview resolves after unmount", async () => {
    const deferred = createDeferred<string | null>();
    const reader = vi.fn(() => deferred.promise);
    const setAttachments = vi.fn();

    function Harness() {
      const attachments = [composerAttachmentViewFromPath("/workspace/unmount-image.png")];
      useLocalFileAttachmentPreviews(attachments, setAttachments, reader);
      return null;
    }

    const { unmount } = render(<Harness />);
    expect(reader).toHaveBeenCalledTimes(1);

    unmount();

    await act(async () => {
      deferred.resolve("data:image/png;base64,LATE");
      await deferred.promise;
    });

    expect(setAttachments).not.toHaveBeenCalled();
  });

  test("batches multiple cached preview backfills into a single setAttachments update", () => {
    rememberLocalFilePreviewDataUrl("/workspace/cached-batch-1.png", "data:image/png;base64,C1");
    rememberLocalFilePreviewDataUrl("/workspace/cached-batch-2.png", "data:image/png;base64,C2");

    const reader = vi.fn(async () => null);
    const setAttachmentsSpy = vi.fn();
    let latestAttachments: ComposerLocalFileAttachmentView[] = [];

    function Harness() {
      const [attachments, setAttachments] = useState<ComposerLocalFileAttachmentView[]>(() => [
        composerAttachmentViewFromPath("/workspace/cached-batch-1.png"),
        composerAttachmentViewFromPath("/workspace/cached-batch-2.png"),
      ]);
      latestAttachments = attachments;

      useLocalFileAttachmentPreviews(
        attachments,
        (update) => {
          setAttachmentsSpy();
          setAttachments(update);
        },
        reader,
      );
      return null;
    }

    render(<Harness />);

    expect(setAttachmentsSpy).toHaveBeenCalledTimes(1);
    expect(reader).not.toHaveBeenCalled();
    expect(latestAttachments.map((item) => item.previewDataUrl)).toEqual([
      "data:image/png;base64,C1",
      "data:image/png;base64,C2",
    ]);
  });
});
