/** @vitest-environment jsdom */

import "./setup";

import { Profiler } from "react";
import { fireEvent, render } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";

import { WorkspaceImagePreviewPane } from "@/components/workspace-image-preview-pane";

Element.prototype.setPointerCapture ??= () => {};
Element.prototype.releasePointerCapture ??= () => {};
Element.prototype.hasPointerCapture ??= () => true;

afterEach(() => {
  vi.restoreAllMocks();
});

test("WorkspaceImagePreviewPane drives pan via DOM ref without re-rendering on pointermove and handles pointercancel", () => {
  const rafQueue: FrameRequestCallback[] = [];
  vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
    rafQueue.push(cb);
    return rafQueue.length;
  });
  vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});

  let counting = false;
  let moveCommits = 0;

  const { container, rerender } = render(
    <Profiler
      id="img-pane"
      onRender={() => {
        if (counting) moveCommits += 1;
      }}
    >
      <WorkspaceImagePreviewPane
        previewState="ready"
        previewDataUrl="data:image/png;base64,AAAA"
        fileLabel="a.png"
      />
    </Profiler>,
  );

  const img = container.querySelector("img")!;
  const surface = img.parentElement!;
  expect(img.style.willChange).toBe("");

  fireEvent.pointerDown(surface, {
    pointerId: 1,
    button: 0,
    isPrimary: true,
    clientX: 100,
    clientY: 100,
  });
  expect(img.style.willChange).toBe("transform");

  counting = true;
  for (let i = 1; i <= 30; i += 1) {
    fireEvent.pointerMove(surface, { pointerId: 1, clientX: 100 + i * 2, clientY: 100 + i });
  }
  counting = false;
  expect(moveCommits).toBe(0);

  while (rafQueue.length > 0) {
    rafQueue.shift()!(performance.now());
  }
  expect(img.style.transform).toBe("translate3d(60px, 30px, 0) scale(1)");

  fireEvent.pointerUp(surface, { pointerId: 1, clientX: 160, clientY: 130 });
  expect(img.style.willChange).toBe("");
  expect(img.style.transform).toBe("translate3d(60px, 30px, 0) scale(1)");

  // Pointercancel must revert transform and NOT zoom in.
  fireEvent.pointerDown(surface, {
    pointerId: 2,
    button: 0,
    isPrimary: true,
    clientX: 160,
    clientY: 130,
  });
  fireEvent.pointerMove(surface, { pointerId: 2, clientX: 200, clientY: 200 });
  fireEvent.pointerCancel(surface, { pointerId: 2, clientX: 200, clientY: 200 });
  expect(img.style.transform).toBe("translate3d(60px, 30px, 0) scale(1)");

  // Switching previewDataUrl resets pan & zoom cleanly.
  rerender(
    <WorkspaceImagePreviewPane
      previewState="ready"
      previewDataUrl="data:image/png;base64,BBBB"
      fileLabel="b.png"
    />,
  );
  expect(container.querySelector("img")!.style.transform).toBe("translate3d(0px, 0px, 0) scale(1)");

  // Sub-threshold (<=4px) click jitter does not mutate transform before zooming.
  const imgB = container.querySelector("img")!;
  const surfaceB = imgB.parentElement!;
  fireEvent.pointerDown(surfaceB, {
    pointerId: 3,
    button: 0,
    isPrimary: true,
    clientX: 100,
    clientY: 100,
  });
  fireEvent.pointerMove(surfaceB, { pointerId: 3, clientX: 102, clientY: 103 });
  while (rafQueue.length > 0) {
    rafQueue.shift()!(performance.now());
  }
  expect(imgB.style.transform).toBe("translate3d(0px, 0px, 0) scale(1)");
  fireEvent.lostPointerCapture(surfaceB, { pointerId: 3 });
  expect(document.body.style.userSelect).toBe("");
  expect(imgB.style.willChange).toBe("");

  // Switching previewState to loading mid-drag cleans up global userSelect without leaking.
  fireEvent.pointerDown(surfaceB, {
    pointerId: 4,
    button: 0,
    isPrimary: true,
    clientX: 100,
    clientY: 100,
  });
  expect(document.body.style.userSelect).toBe("none");
  rerender(
    <WorkspaceImagePreviewPane
      previewState="loading"
      previewDataUrl="data:image/png;base64,BBBB"
      fileLabel="b.png"
    />,
  );
  expect(document.body.style.userSelect).toBe("");
});
