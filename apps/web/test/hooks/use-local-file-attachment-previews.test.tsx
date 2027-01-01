/** @vitest-environment jsdom */

import "../components/setup";

import { act, render } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, test, vi } from "vitest";

import {
  composerAttachmentViewFromPath,
  type ComposerLocalFileAttachmentView,
} from "@spiritagent/ui/composer";
import { useLocalFileAttachmentPreviews } from "@/hooks/useLocalFileAttachmentPreviews";

describe("useLocalFileAttachmentPreviews", () => {
  test("does not storm-refetch when caller passes an inline setAttachments wrapper across re-renders", async () => {
    const deferred = Promise.withResolvers<string | null>();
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
    const deferredA = Promise.withResolvers<string | null>();
    const deferredB = Promise.withResolvers<string | null>();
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

    await act(async () => {
      deferredA.resolve("data:image/png;base64,AAA");
      await deferredA.promise;
    });

    expect(latestAttachments[0]?.previewDataUrl).toBe("data:image/png;base64,AAA");
    expect(latestAttachments[1]?.previewDataUrl).toBeNull();
    expect(reader).toHaveBeenCalledTimes(2);

    await act(async () => {
      deferredB.resolve("data:image/png;base64,BBB");
      await deferredB.promise;
    });

    expect(latestAttachments[0]?.previewDataUrl).toBe("data:image/png;base64,AAA");
    expect(latestAttachments[1]?.previewDataUrl).toBe("data:image/png;base64,BBB");
    expect(reader).toHaveBeenCalledTimes(2);
  });

  test("does not re-fetch paths that resolved to null across sibling updates and re-renders", async () => {
    const deferredFail = Promise.withResolvers<string | null>();
    const deferredOk = Promise.withResolvers<string | null>();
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

    expect(
      reader.mock.calls.filter(([filePath]) => filePath === "/workspace/null-fail.png"),
    ).toHaveLength(1);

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
    const nullDeferred = Promise.withResolvers<string | null>();
    const rejectDeferred = Promise.withResolvers<string | null>();
    const retryNullDeferred = Promise.withResolvers<string | null>();
    const retryRejectDeferred = Promise.withResolvers<string | null>();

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

    act(() => {
      setAttachmentsRef([]);
    });

    await act(async () => {
      nullDeferred.resolve(null);
      rejectDeferred.reject(new Error("Transient read failure"));
      await Promise.allSettled([nullDeferred.promise, rejectDeferred.promise]);
    });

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
    const deferred = Promise.withResolvers<string | null>();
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

  test("ignores an old read completing after removal and reattachment of the same path", async () => {
    const pending = Promise.withResolvers<string | null>();
    const reader = vi
      .fn()
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValueOnce("data:image/png;base64,NEW");
    const file = () => composerAttachmentViewFromPath("/workspace/replace.png");
    let replace!: (next: ComposerLocalFileAttachmentView[]) => void;
    function Harness() {
      const [attachments, setAttachments] = useState(() => [file()]);
      replace = setAttachments;
      useLocalFileAttachmentPreviews(attachments, setAttachments, reader);
      return <span>{attachments[0]?.previewDataUrl}</span>;
    }
    const view = render(<Harness />);
    act(() => replace([]));
    act(() => replace([file()]));
    await view.findByText("data:image/png;base64,NEW");
    await act(async () => pending.resolve("data:image/png;base64,OLD"));
    view.getByText("data:image/png;base64,NEW");
  });

  test("reads fresh data when the same file is attached again", async () => {
    const reader = vi
      .fn()
      .mockResolvedValueOnce("data:image/png;base64,ONE")
      .mockResolvedValueOnce("data:image/png;base64,TWO");
    function Harness() {
      const [attachments, setAttachments] = useState(() => [
        composerAttachmentViewFromPath("/workspace/new.png"),
      ]);
      useLocalFileAttachmentPreviews(attachments, setAttachments, reader);
      return <span>{attachments[0]?.previewDataUrl}</span>;
    }
    const first = render(<Harness />);
    await first.findByText("data:image/png;base64,ONE");
    first.unmount();
    await render(<Harness />).findByText("data:image/png;base64,TWO");
  });
});
