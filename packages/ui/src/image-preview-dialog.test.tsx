/** @vitest-environment jsdom */

import { act } from "react";
import { describe, expect, it, vi } from "vitest";

import { copyImageToClipboard, ImagePreviewDialog } from "./image-preview-dialog.js";
import { render, unmount } from "./test/render.js";

function mockImageClipboard(type: string) {
  const write = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { clipboard: { write } });
  vi.stubGlobal(
    "ClipboardItem",
    class {
      constructor(public readonly items: Record<string, Blob>) {}
    },
  );
  vi.stubGlobal("fetch", async () => ({ blob: async () => new Blob(["image"], { type }) }));
  return write;
}

it("ignores stale copy completions after the preview changes and cancels the reset timer on unmount", async () => {
  vi.useFakeTimers();
  const setTimeoutSpy = vi.spyOn(window, "setTimeout");
  const clearTimeoutSpy = vi.spyOn(window, "clearTimeout");
  const pendingWrites: Array<() => void> = [];
  const write = mockImageClipboard("image/png");
  write.mockImplementation(() => new Promise<void>((resolve) => pendingWrites.push(resolve)));
  const preview = (src: string) =>
    render(
      <ImagePreviewDialog
        open
        onOpenChange={() => {}}
        src={src}
        closeLabel="Close Image Preview"
        copyLabel="Copy Image"
        copiedLabel="Copied"
      />,
    );
  const startCopy = async () => {
    const button = document.querySelector<HTMLButtonElement>('button[aria-label="Copy Image"]')!;
    await act(async () => button.click());
    expect(pendingWrites).toHaveLength(1);
  };
  const finishCopy = async () => {
    await act(async () => pendingWrites.shift()!());
  };

  preview("data:image/png;base64,AAA=");
  await startCopy();
  preview("data:image/png;base64,BBB=");
  await finishCopy();
  expect(document.querySelector('button[aria-label="Copied"]')).toBeNull();

  await startCopy();
  setTimeoutSpy.mockClear();
  await finishCopy();
  expect(document.querySelector('button[aria-label="Copied"]')).not.toBeNull();
  const timer = setTimeoutSpy.mock.results.find(
    (_, i) => Number(setTimeoutSpy.mock.calls[i]?.[1]) > 0,
  );
  expect(timer).toBeDefined();
  unmount();
  expect(clearTimeoutSpy).toHaveBeenCalledWith(timer!.value);
});

describe("copyImageToClipboard", () => {
  it.each([true, false])(
    "closes the bitmap after PNG conversion (canvas available: %s)",
    async (available) => {
      const write = mockImageClipboard("image/webp");
      const bitmap = { width: 20, height: 10, close: vi.fn() };
      vi.stubGlobal("createImageBitmap", async () => bitmap);
      const drawImage = vi.fn();
      vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(
        available ? ({ drawImage } as unknown as CanvasRenderingContext2D) : null,
      );
      const png = new Blob(["png"], { type: "image/png" });
      vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((cb) => cb(png));

      const copy = copyImageToClipboard("data:image/webp;base64,AAA=");
      if (available) {
        await copy;
        expect(drawImage).toHaveBeenCalledWith(bitmap, 0, 0);
        expect(write).toHaveBeenCalledWith([{ items: { "image/png": png } }]);
      } else {
        await expect(copy).rejects.toThrow(/canvas/i);
        expect(write).not.toHaveBeenCalled();
      }
      expect(bitmap.close).toHaveBeenCalledTimes(1);
    },
  );
});
