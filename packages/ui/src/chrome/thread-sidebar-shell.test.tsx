/** @vitest-environment jsdom */

import { act } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { render } from "../test/render.js";
import { THREAD_SIDEBAR_MIN_WIDTH_PX } from "./chrome-tokens.js";
import { ThreadSidebarShell } from "./thread-sidebar-shell.js";

afterEach(() => {
  for (const style of document.head.querySelectorAll("style")) {
    style.remove();
  }
});

describe("ThreadSidebarShell SSR hydration parity", () => {
  it("keeps server and mobile markup identical before hydration", () => {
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

    expect(mobileClientInitialHtml).toBe(serverHtml);
  });
});

describe("ThreadSidebarShell resize handle", () => {
  it("exposes WAI-ARIA window splitter attributes and Arrow/Home/End resizing", () => {
    const onWidthChange = vi.fn();
    const onWidthCommit = vi.fn();

    const container = render(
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

    const separator = container.querySelector<HTMLElement>('[role="separator"]');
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

    const container = render(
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

    const separator = container.querySelector<HTMLElement>('[role="separator"]');
    expect(separator).not.toBeNull();
    if (separator) {
      separator.setPointerCapture = vi.fn();
      separator.releasePointerCapture = vi.fn();
    }

    act(() => {
      separator?.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, clientX: 260 }));
    });
    expect(document.head.querySelector("style")?.textContent).toContain("col-resize");

    render(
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

    act(() => {
      separator?.dispatchEvent(new MouseEvent("pointermove", { bubbles: true, clientX: 340 }));
      separator?.dispatchEvent(new MouseEvent("pointerup", { bubbles: true, clientX: 340 }));
    });
    expect(onWidthChange).not.toHaveBeenCalled();
    expect(onWidthCommit).not.toHaveBeenCalled();
  });
});
