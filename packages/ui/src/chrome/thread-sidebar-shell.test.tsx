import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { THREAD_SIDEBAR_MIN_WIDTH_PX } from "./chrome-tokens.js";
import { ThreadSidebarShell } from "./thread-sidebar-shell.js";

describe("ThreadSidebarShell SSR hydration parity", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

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
