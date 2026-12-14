/** @vitest-environment jsdom */

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { DESKTOP_REDUCED_TRANSPARENCY_OPAQUE_CLASS } from "./chrome.js";
import {
  copyImageToClipboard,
  IMAGE_PREVIEW_FLOATING_ACTION_BUTTON_CLASS,
  ImagePreviewDialog,
} from "./image-preview-dialog.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement | null = null;
let root: Root | null = null;

afterEach(() => {
  if (root) {
    act(() => {
      root?.unmount();
    });
    root = null;
  }
  container?.remove();
  container = null;
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function renderPreview(element: React.ReactElement) {
  if (!container) {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  }
  act(() => {
    root?.render(element);
  });
}

describe("ImagePreviewDialog", () => {
  it("wires an accessible sr-only DialogTitle via aria-labelledby", () => {
    renderPreview(
      <ImagePreviewDialog
        open
        onOpenChange={() => {}}
        src="data:image/png;base64,iVBORw0KGgo="
        titleLabel="Diagram Preview"
        closeLabel="Close Image Preview"
        copyLabel="Copy Image"
        copiedLabel="Copied"
        downloadLabel="Download Image"
        onSave={() => {}}
      />,
    );

    const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
    const title = document.querySelector<HTMLElement>('[data-slot="dialog-title"]');
    expect(dialog).not.toBeNull();
    expect(title).not.toBeNull();
    expect(dialog?.contains(title)).toBe(true);
    expect(dialog?.getAttribute("aria-labelledby")).toBe(title?.id);
    expect(title?.textContent).toBe("Diagram Preview");
    expect(title?.className.split(/\s+/)).toContain("sr-only");
  });

  it("includes the reduced-transparency opaque fallback and minimum frame clearance for floating controls", () => {
    expect(IMAGE_PREVIEW_FLOATING_ACTION_BUTTON_CLASS.split(/\s+/)).toContain(
      DESKTOP_REDUCED_TRANSPARENCY_OPAQUE_CLASS,
    );

    renderPreview(
      <ImagePreviewDialog
        open
        onOpenChange={() => {}}
        src="data:image/png;base64,iVBORw0KGgo="
        closeLabel="Close Image Preview"
        copyLabel="Copy Image"
        downloadLabel="Download Image"
        onSave={() => {}}
      />,
    );

    const frame = document.querySelector<HTMLElement>('[data-slot="image-preview-frame"]');
    expect(frame).not.toBeNull();
    const frameTokens = frame?.className.split(/\s+/) ?? [];
    expect(frameTokens).toContain("min-w-44");
    expect(frameTokens).toContain("min-h-14");

    const closeButton = document.querySelector<HTMLButtonElement>(
      'button[aria-label="Close Image Preview"]',
    );
    const copyButton = document.querySelector<HTMLButtonElement>('button[aria-label="Copy Image"]');
    const downloadButton = document.querySelector<HTMLButtonElement>(
      'button[aria-label="Download Image"]',
    );
    expect(closeButton).not.toBeNull();
    expect(copyButton).not.toBeNull();
    expect(downloadButton).not.toBeNull();
    expect(closeButton?.className.split(/\s+/)).toContain(
      DESKTOP_REDUCED_TRANSPARENCY_OPAQUE_CLASS,
    );
    expect(copyButton?.className.split(/\s+/)).toContain(DESKTOP_REDUCED_TRANSPARENCY_OPAQUE_CLASS);
    expect(downloadButton?.className.split(/\s+/)).toContain(
      DESKTOP_REDUCED_TRANSPARENCY_OPAQUE_CLASS,
    );
  });

  it("clears the copied reset timer on unmount and ignores stale copy completions after src changes", async () => {
    vi.useFakeTimers();
    const setTimeoutSpy = vi.spyOn(window, "setTimeout");
    const clearTimeoutSpy = vi.spyOn(window, "clearTimeout");

    const pendingWrites: Array<() => void> = [];
    const clipboardWrite = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          pendingWrites.push(resolve);
        }),
    );
    const flushMicrotasks = async () => {
      for (let i = 0; i < 6; i += 1) {
        await Promise.resolve();
      }
    };

    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        blob: () => Promise.resolve(new Blob(["png"], { type: "image/png" })),
      }),
    );
    vi.stubGlobal(
      "ClipboardItem",
      class MockClipboardItem {
        constructor(public readonly items: Record<string, Blob>) {}
      },
    );
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { write: clipboardWrite },
    });

    try {
      renderPreview(
        <ImagePreviewDialog
          open
          onOpenChange={() => {}}
          src="data:image/png;base64,AAA="
          closeLabel="Close Image Preview"
          copyLabel="Copy Image"
          copiedLabel="Copied"
        />,
      );

      const copyButton = document.querySelector<HTMLButtonElement>(
        'button[aria-label="Copy Image"]',
      );
      expect(copyButton).not.toBeNull();

      await act(async () => {
        copyButton?.click();
        await flushMicrotasks();
      });
      expect(pendingWrites).toHaveLength(1);

      // Switch src while the copy promise is still in flight; stale completion must not mark copied.
      renderPreview(
        <ImagePreviewDialog
          open
          onOpenChange={() => {}}
          src="data:image/png;base64,BBB="
          closeLabel="Close Image Preview"
          copyLabel="Copy Image"
          copiedLabel="Copied"
        />,
      );

      await act(async () => {
        pendingWrites.shift()?.();
        await flushMicrotasks();
      });
      expect(document.querySelector('button[aria-label="Copied"]')).toBeNull();

      // Trigger a fresh copy on the new src, let it resolve, then unmount before the 1500ms timer fires.
      const secondCopyButton = document.querySelector<HTMLButtonElement>(
        'button[aria-label="Copy Image"]',
      );
      await act(async () => {
        secondCopyButton?.click();
        await flushMicrotasks();
      });
      expect(pendingWrites).toHaveLength(1);
      await act(async () => {
        pendingWrites.shift()?.();
        await flushMicrotasks();
      });
      expect(document.querySelector('button[aria-label="Copied"]')).not.toBeNull();

      const copyTimerCallIndex = setTimeoutSpy.mock.calls.findIndex(([, delay]) => delay === 1500);
      expect(copyTimerCallIndex).toBeGreaterThanOrEqual(0);
      const copyTimerId = setTimeoutSpy.mock.results[copyTimerCallIndex]?.value;

      act(() => {
        root?.unmount();
        root = null;
      });
      expect(clearTimeoutSpy).toHaveBeenCalledWith(copyTimerId);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("copyImageToClipboard", () => {
  it("always closes the created ImageBitmap even when canvas encoding fails", async () => {
    const close = vi.fn();
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        blob: () => Promise.resolve(new Blob(["jpeg"], { type: "image/jpeg" })),
      }),
    );
    vi.stubGlobal("createImageBitmap", vi.fn().mockResolvedValue({ width: 16, height: 16, close }));
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);

    try {
      await expect(copyImageToClipboard("data:image/jpeg;base64,AAA=")).rejects.toThrow(
        "Canvas 2D context unavailable",
      );
      expect(close).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("closes the created ImageBitmap after successful re-encoding to PNG", async () => {
    const close = vi.fn();
    const drawImage = vi.fn();
    const clipboardWrite = vi.fn().mockResolvedValue(undefined);

    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        blob: () => Promise.resolve(new Blob(["webp"], { type: "image/webp" })),
      }),
    );
    vi.stubGlobal("createImageBitmap", vi.fn().mockResolvedValue({ width: 20, height: 10, close }));
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
      drawImage,
    } as unknown as CanvasRenderingContext2D);
    vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((cb) => {
      cb(new Blob(["png"], { type: "image/png" }));
    });
    vi.stubGlobal(
      "ClipboardItem",
      class MockClipboardItem {
        constructor(public readonly items: Record<string, Blob>) {}
      },
    );
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { write: clipboardWrite },
    });

    try {
      await copyImageToClipboard("data:image/webp;base64,AAA=");
      expect(drawImage).toHaveBeenCalledTimes(1);
      expect(close).toHaveBeenCalledTimes(1);
      expect(clipboardWrite).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
