/** @vitest-environment jsdom */

import { act } from "react";
import { expect, it, vi } from "vitest";

import { render } from "../test/render.js";
import { ComposerLocalFileStrip } from "./composer-local-file-strip.js";
import { buildComposerLabels, ComposerLabelsProvider } from "./labels.js";

it("keeps attachment removal and image preview independently accessible", () => {
  const labels = buildComposerLabels((key, params) =>
    params?.name ? `${key} ${params.name}` : key,
  );
  const image = {
    id: "/workspace/diagram.png",
    path: "/workspace/diagram.png",
    name: "diagram.png",
    isImage: true,
    previewDataUrl: "data:image/png;base64,iVBORw0KGgo=",
  };
  const onRemove = vi.fn();
  const container = render(
    <ComposerLabelsProvider value={labels}>
      <ComposerLocalFileStrip attachments={[image]} onRemove={onRemove} />
    </ComposerLabelsProvider>,
  );
  const preview = container.querySelector<HTMLButtonElement>(
    `button[aria-label="${labels.viewLargeImage}: ${image.name}"]`,
  )!;
  const remove = container.querySelector<HTMLButtonElement>(
    `button[aria-label="${labels.removeAttachment(image.name)}"]`,
  )!;
  for (const button of [preview, remove]) {
    expect(button.parentElement!.closest('button, [role="button"]')).toBeNull();
  }

  for (const key of ["Enter", " "]) {
    const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
    act(() => {
      remove.dispatchEvent(event);
    });
    expect(event.defaultPrevented).toBe(false);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  }
  act(() => remove.click());
  expect(onRemove).toHaveBeenCalledWith(image.path);
  expect(document.querySelector('[role="dialog"]')).toBeNull();

  act(() => preview.click());
  const dialog = document.querySelector('[role="dialog"]')!;
  const title = document.getElementById(dialog.getAttribute("aria-labelledby")!);
  expect(dialog.contains(title)).toBe(true);
  expect(title?.textContent).toBe(image.name);
  expect(onRemove).toHaveBeenCalledTimes(1);
});
