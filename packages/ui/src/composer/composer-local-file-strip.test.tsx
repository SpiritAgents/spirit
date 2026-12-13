/** @vitest-environment jsdom */

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ComposerLocalFileStrip } from "./composer-local-file-strip.js";
import { buildComposerLabels, ComposerLabelsProvider } from "./labels.js";
import type { ComposerLocalFileAttachmentView } from "./local-file-attachments.js";

const TEST_LABELS = buildComposerLabels((key, params) => {
  switch (key) {
    case "app.viewLargeImage":
      return "View Large Image";
    case "composer.removeAttachment":
      return `Remove ${String(params?.name ?? "")}`;
    case "app.closeImagePreview":
      return "Close Image Preview";
    case "app.copyImage":
      return "Copy Image";
    case "app.imageCopied":
      return "Image Copied";
    case "app.downloadImage":
      return "Download Image";
    default:
      return key;
  }
});

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => {
    root.unmount();
  });
  container.remove();
});

const PREVIEWABLE_IMAGE: ComposerLocalFileAttachmentView = {
  id: "/workspace/diagram.png",
  path: "/workspace/diagram.png",
  name: "diagram.png",
  isImage: true,
  previewDataUrl: "data:image/png;base64,iVBORw0KGgo=",
};

describe("ComposerLocalFileStrip", () => {
  it("renders preview and remove as sibling buttons without nested interactive controls", () => {
    const onRemove = vi.fn();
    act(() => {
      root.render(
        <ComposerLabelsProvider value={TEST_LABELS}>
          <ComposerLocalFileStrip attachments={[PREVIEWABLE_IMAGE]} onRemove={onRemove} />
        </ComposerLabelsProvider>,
      );
    });

    const buttons = Array.from(container.querySelectorAll<HTMLButtonElement>("button"));
    expect(buttons).toHaveLength(2);

    const previewButton = buttons.find(
      (button) =>
        button.getAttribute("aria-label")?.includes("diagram.png") &&
        button.getAttribute("aria-label")?.includes("View Large Image"),
    );
    const removeButton = buttons.find(
      (button) => button.getAttribute("aria-label") === "Remove diagram.png",
    );

    expect(previewButton).toBeTruthy();
    expect(removeButton).toBeTruthy();
    expect(previewButton!.contains(removeButton!)).toBe(false);
    expect(removeButton!.contains(previewButton!)).toBe(false);
    expect(removeButton!.closest('[role="button"]')).toBeNull();
    expect(previewButton!.className).toContain("focus-visible:ring-2");
    expect(previewButton!.className).toContain("focus-visible:ring-ring/50");
  });

  it("does not hijack Enter or Space on Remove button to open preview dialog", () => {
    const onRemove = vi.fn();
    act(() => {
      root.render(
        <ComposerLabelsProvider value={TEST_LABELS}>
          <ComposerLocalFileStrip attachments={[PREVIEWABLE_IMAGE]} onRemove={onRemove} />
        </ComposerLabelsProvider>,
      );
    });

    const removeButton = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Remove diagram.png"]',
    )!;

    for (const key of ["Enter", " "]) {
      const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
      act(() => {
        removeButton.dispatchEvent(event);
      });
      expect(event.defaultPrevented).toBe(false);
      expect(document.body.querySelector('[role="dialog"]')).toBeNull();
    }

    act(() => {
      removeButton.click();
    });
    expect(onRemove).toHaveBeenCalledTimes(1);
    expect(onRemove).toHaveBeenCalledWith("/workspace/diagram.png");
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();
  });

  it("opens the preview dialog when activating the preview button", () => {
    const onRemove = vi.fn();
    act(() => {
      root.render(
        <ComposerLabelsProvider value={TEST_LABELS}>
          <ComposerLocalFileStrip attachments={[PREVIEWABLE_IMAGE]} onRemove={onRemove} />
        </ComposerLabelsProvider>,
      );
    });

    const previewButton = container.querySelector<HTMLButtonElement>(
      'button[aria-label="View Large Image: diagram.png"]',
    )!;
    act(() => {
      previewButton.click();
    });

    expect(document.body.querySelector('[role="dialog"]')).toBeTruthy();
    expect(onRemove).not.toHaveBeenCalled();
  });
});
