/** @vitest-environment jsdom */

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { THREAD_SIDEBAR_MIN_WIDTH_PX } from "./chrome-tokens.js";
import { ThreadSidebarShell } from "./thread-sidebar-shell.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement | null = null;
let root: Root | null = null;

afterEach(() => {
  vi.unstubAllGlobals();
  if (root) {
    act(() => {
      root?.unmount();
    });
    root = null;
  }
  container?.remove();
  container = null;
  // Clean up any leftover cursor style tags if a test fails mid-drag.
  for (const style of document.head.querySelectorAll("style")) {
    style.remove();
  }
});

function renderShell(element: React.ReactElement) {
  if (!container) {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  }
  act(() => {
    root?.render(element);
  });
}

describe("ThreadSidebarShell SSR hydration parity", () => {
  it("renders identical initial resize cursor across SSR and narrow mobile viewports", () => {
    const element = (
      <ThreadSidebarShell
        open
        widthPx={THREAD_SIDEBAR_MIN_WIDTH_PX}
        onWidthChange={() => {}}
        resizeAriaLabel="Resize sidebar"
      >
        <div>Sidebar content</div>
      </ThreadSidebarShell>
    );

    vi.stubGlobal("window", undefined);
    const serverHtml = renderToStaticMarkup(element);

    vi.stubGlobal("window", { innerWidth: 375 });
    const mobileClientInitialHtml = renderToStaticMarkup(element);

    expect(serverHtml).toContain("cursor:e-resize");
    expect(mobileClientInitialHtml).toBe(serverHtml);
  });
});

describe("ThreadSidebarShell resize handle", () => {
  it.each([
    { useTranslucency: false, useContentTranslucency: false },
    { useTranslucency: true, useContentTranslucency: false },
    { useTranslucency: true, useContentTranslucency: true },
  ])("keeps focus on the same hairline as hover with %o", (appearance) => {
    renderShell(
      <ThreadSidebarShell
        {...appearance}
        open
        widthPx={260}
        onWidthChange={() => {}}
        resizeAriaLabel="Resize sidebar"
      >
        <div>Sidebar content</div>
      </ThreadSidebarShell>,
    );

    const handle = container!.querySelector<HTMLElement>('[role="separator"]')!;
    const line = handle.querySelector<HTMLElement>('[data-spirit-edge="thread-sidebar-divider"]')!;
    expect(handle.className).not.toContain("focus-visible:");
    expect(line.classList.contains("w-px")).toBe(true);
    const classes = Array.from(line.classList);
    const hover = classes.filter((name) => name.includes("group-hover:"));
    expect(hover.length).toBeGreaterThan(0);
    expect(classes.filter((name) => name.includes("group-focus-visible:"))).toEqual(
      hover.map((name) => name.replace("group-hover:", "group-focus-visible:")),
    );
  });

  it("exposes WAI-ARIA window splitter attributes and Arrow/Home/End resizing", () => {
    const onWidthChange = vi.fn();
    const onWidthCommit = vi.fn();

    renderShell(
      <ThreadSidebarShell
        open
        widthPx={260}
        minWidthPx={200}
        maxWidthPx={420}
        onWidthChange={onWidthChange}
        onWidthCommit={onWidthCommit}
        resizeAriaLabel="Resize sidebar"
      >
        <div>Sidebar content</div>
      </ThreadSidebarShell>,
    );

    const separator = container?.querySelector<HTMLElement>('[role="separator"]');
    expect(separator).not.toBeNull();
    expect(separator?.getAttribute("tabindex")).toBe("0");
    expect(separator?.getAttribute("aria-orientation")).toBe("vertical");
    expect(separator?.getAttribute("aria-valuemin")).toBe("200");
    expect(separator?.getAttribute("aria-valuemax")).toBe("420");
    expect(separator?.getAttribute("aria-valuenow")).toBe("260");

    act(() => {
      separator?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    });
    expect(onWidthChange).toHaveBeenLastCalledWith(276);
    expect(onWidthCommit).toHaveBeenLastCalledWith(276);

    act(() => {
      separator?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowLeft", shiftKey: true, bubbles: true }),
      );
    });
    expect(onWidthChange).toHaveBeenLastCalledWith(212);
    expect(onWidthCommit).toHaveBeenLastCalledWith(212);

    act(() => {
      separator?.dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true }));
    });
    expect(onWidthChange).toHaveBeenLastCalledWith(200);
    expect(onWidthCommit).toHaveBeenLastCalledWith(200);

    act(() => {
      separator?.dispatchEvent(new KeyboardEvent("keydown", { key: "End", bubbles: true }));
    });
    expect(onWidthChange).toHaveBeenLastCalledWith(420);
    expect(onWidthCommit).toHaveBeenLastCalledWith(420);
  });

  it("clears global resize cursor and drag state when the sidebar closes mid-drag", () => {
    const onWidthChange = vi.fn();
    const onWidthCommit = vi.fn();

    renderShell(
      <ThreadSidebarShell
        open
        widthPx={260}
        minWidthPx={200}
        maxWidthPx={420}
        onWidthChange={onWidthChange}
        onWidthCommit={onWidthCommit}
        resizeAriaLabel="Resize sidebar"
      >
        <div>Sidebar content</div>
      </ThreadSidebarShell>,
    );

    const separator = container?.querySelector<HTMLElement>('[role="separator"]');
    expect(separator).not.toBeNull();
    if (separator) {
      separator.setPointerCapture = vi.fn();
      separator.releasePointerCapture = vi.fn();
    }

    act(() => {
      separator?.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, clientX: 260 }));
    });
    expect(document.head.querySelector("style")?.textContent).toContain("col-resize");

    // Close sidebar while pointer drag is still active.
    renderShell(
      <ThreadSidebarShell
        open={false}
        widthPx={260}
        minWidthPx={200}
        maxWidthPx={420}
        onWidthChange={onWidthChange}
        onWidthCommit={onWidthCommit}
        resizeAriaLabel="Resize sidebar"
      >
        <div>Sidebar content</div>
      </ThreadSidebarShell>,
    );

    expect(document.head.querySelector("style")).toBeNull();
    expect(separator?.getAttribute("tabindex")).toBe("-1");

    // Subsequent stray pointermove/pointerup after closing must not resize or commit stale width.
    act(() => {
      separator?.dispatchEvent(new MouseEvent("pointermove", { bubbles: true, clientX: 340 }));
      separator?.dispatchEvent(new MouseEvent("pointerup", { bubbles: true, clientX: 340 }));
    });
    expect(onWidthChange).not.toHaveBeenCalled();
    expect(onWidthCommit).not.toHaveBeenCalled();
  });
});
