import { describe, expect, it, vi } from "vitest";

import { openWorkspaceUrlWithFallback } from "../../src/lib/workspace-url-navigation";

describe("openWorkspaceUrlWithFallback", () => {
  it("reveals workspace tools and conversation surface when extension link handles the URL", async () => {
    const openExtensionLink = vi.fn(async () => true);
    const openExternalUrl = vi.fn(async () => undefined);
    const onRevealWorkspaceTools = vi.fn();

    const outcome = await openWorkspaceUrlWithFallback(
      "  https://example.com/docs  ",
      {
        openExtensionLink,
        openExternalUrl,
        onRevealWorkspaceTools,
        isShellUnderlayHidden: () => false,
      },
      "tab-1",
    );

    expect(outcome).toBe("workspace-tools");
    expect(openExtensionLink).toHaveBeenCalledWith({
      url: "https://example.com/docs",
      sourceTabId: "tab-1",
    });
    expect(onRevealWorkspaceTools).toHaveBeenCalledTimes(1);
    expect(openExternalUrl).not.toHaveBeenCalled();
  });

  it("opens URLs externally when an OOBE or LaunchSplash overlay hides the app shell", async () => {
    const openExtensionLink = vi.fn(async () => true);
    const openExternalUrl = vi.fn(async () => undefined);
    const onRevealWorkspaceTools = vi.fn();

    const outcome = await openWorkspaceUrlWithFallback("https://example.com/docs", {
      openExtensionLink,
      openExternalUrl,
      onRevealWorkspaceTools,
      isShellUnderlayHidden: () => true,
    });

    expect(outcome).toBe("external");
    expect(openExternalUrl).toHaveBeenCalledWith("https://example.com/docs");
    expect(openExtensionLink).not.toHaveBeenCalled();
    expect(onRevealWorkspaceTools).not.toHaveBeenCalled();
  });

  it("falls back to external browser when extension link declines the URL", async () => {
    const openExtensionLink = vi.fn(async () => false);
    const openExternalUrl = vi.fn(async () => undefined);
    const onRevealWorkspaceTools = vi.fn();

    const outcome = await openWorkspaceUrlWithFallback("http://127.0.0.1:4173/", {
      openExtensionLink,
      openExternalUrl,
      onRevealWorkspaceTools,
      isShellUnderlayHidden: () => false,
    });

    expect(outcome).toBe("external");
    expect(openExternalUrl).toHaveBeenCalledWith("http://127.0.0.1:4173/");
    expect(onRevealWorkspaceTools).not.toHaveBeenCalled();
  });

  it("ignores non-HTTP(S) and invalid URLs", async () => {
    const openExtensionLink = vi.fn(async () => true);
    const openExternalUrl = vi.fn(async () => undefined);
    const onRevealWorkspaceTools = vi.fn();

    for (const invalid of ["", "not a url", "file:///etc/passwd", "javascript:alert(1)"]) {
      const outcome = await openWorkspaceUrlWithFallback(invalid, {
        openExtensionLink,
        openExternalUrl,
        onRevealWorkspaceTools,
        isShellUnderlayHidden: () => false,
      });
      expect(outcome).toBe("ignored");
    }

    expect(openExtensionLink).not.toHaveBeenCalled();
    expect(openExternalUrl).not.toHaveBeenCalled();
    expect(onRevealWorkspaceTools).not.toHaveBeenCalled();
  });
});
