/** @vitest-environment jsdom */

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { ReviewCommentHunkView } from "./review-comment-hunk-view.js";

const SAMPLE_HUNK = `@@ -1,3 +1,4 @@
 const a = 1;
-const b = 2;
+const b = 3;
+const c = 4;
 export { a, b, c };`;

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  if (typeof globalThis.ResizeObserver === "undefined") {
    globalThis.ResizeObserver = class ResizeObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
});

describe("ReviewCommentHunkView", () => {
  let host: HTMLDivElement | null = null;
  let root: Root | null = null;

  afterEach(() => {
    if (root) {
      act(() => {
        root?.unmount();
      });
      root = null;
    }
    host?.remove();
    host = null;
  });

  function renderHunk(props: Partial<Parameters<typeof ReviewCommentHunkView>[0]> = {}) {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => {
      root?.render(
        <ReviewCommentHunkView path="src/example.ts" diffHunk={SAMPLE_HUNK} {...props} />,
      );
    });
    return host;
  }

  it("caps the ScrollArea viewport max-height and avoids conflicting overflow-x-auto on the root", () => {
    const container = renderHunk();
    const scrollRoot = container.querySelector('[data-slot="scroll-area"]');
    const viewport = container.querySelector('[data-slot="scroll-area-viewport"]');

    expect(scrollRoot).not.toBeNull();
    expect(viewport).not.toBeNull();
    expect(scrollRoot?.className).toContain("max-h-48");
    expect(scrollRoot?.className).toContain("overflow-hidden");
    expect(scrollRoot?.className).not.toContain("overflow-x-auto");
    expect(viewport?.className).toContain("max-h-[inherit]");
  });

  it("renders without a ScrollArea wrapper in embedded layout", () => {
    const container = renderHunk({ layout: "embedded" });

    expect(container.querySelector('[data-slot="scroll-area"]')).toBeNull();
    expect(container.querySelector(".unified-diff-root")).not.toBeNull();
  });
});
