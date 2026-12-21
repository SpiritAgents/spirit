/** @vitest-environment jsdom */

import "../components/setup";

import { act, cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";

import { ExtensionTabHost } from "@/components/extension-tab-host";
import { SPIRIT_EXTENSION_TAB_READY_REQUEST } from "@/lib/extension-tab-frame";

const contribution = {
  id: "notes",
  name: "Notes",
  path: "notes.html",
  icon: { type: "spirit" as const, name: "globe" },
  defaultScope: "window-shared" as const,
};

function makeTab(index: number) {
  return {
    id: `inst-${index}`,
    kind: "extension" as const,
    extensionId: `personal/demo-${index}`,
    contributionId: "notes",
    instanceId: `inst-${index}`,
    channelId: `chan-${index}`,
    scope: { kind: "window-shared" as const },
  };
}

afterEach(() => {
  cleanup();
  document.documentElement.className = "";
  document.documentElement.removeAttribute("style");
});

describe("useExtensionPageContext shared observer and visibility gating", () => {
  test("shares one MutationObserver and cached theme snapshot across active iframes and deduplicates no-op mutations", async () => {
    const origMutationObserver = globalThis.MutationObserver;
    let observerCount = 0;
    let disconnectCount = 0;
    class CountingMutationObserver extends origMutationObserver {
      constructor(cb: MutationCallback) {
        super(cb);
        observerCount += 1;
      }
      override disconnect() {
        disconnectCount += 1;
        super.disconnect();
      }
    }
    globalThis.MutationObserver = CountingMutationObserver;

    const origGetComputedStyle = window.getComputedStyle.bind(window);
    let rootComputedStyleCalls = 0;
    const gcsSpy = vi.spyOn(window, "getComputedStyle").mockImplementation((el, pseudo) => {
      if (el === document.documentElement) {
        rootComputedStyleCalls += 1;
      }
      return origGetComputedStyle(el, pseudo);
    });

    try {
      const { container, unmount } = render(
        <>
          <ExtensionTabHost tab={makeTab(0)} contribution={contribution} active />
          <ExtensionTabHost tab={makeTab(1)} contribution={contribution} active />
          <ExtensionTabHost tab={makeTab(2)} contribution={contribution} active />
        </>,
      );

      expect(observerCount).toBe(1);
      const iframes = Array.from(container.querySelectorAll("iframe"));
      const spies = iframes.map((frame) => vi.spyOn(frame.contentWindow!, "postMessage"));

      // Reset after initial mount sync
      rootComputedStyleCalls = 0;
      for (const spy of spies) spy.mockClear();

      // Real theme class change: 1 computed style scan shared by all 3 frames, 1 postMessage each
      await act(async () => {
        document.documentElement.className = "dark";
        await Promise.resolve();
      });
      expect(rootComputedStyleCalls).toBe(1);
      for (const spy of spies) {
        expect(spy).toHaveBeenCalledTimes(1);
        expect(spy.mock.calls[0]![0]).toMatchObject({
          theme: { htmlClassName: "dark" },
        });
      }

      // No-op class attribute mutation: signature unchanged, 0 postMessages sent
      rootComputedStyleCalls = 0;
      for (const spy of spies) spy.mockClear();
      await act(async () => {
        document.documentElement.setAttribute("class", "dark");
        await Promise.resolve();
      });
      expect(rootComputedStyleCalls).toBe(1);
      for (const spy of spies) {
        expect(spy).not.toHaveBeenCalled();
      }

      unmount();
      expect(disconnectCount).toBe(1);
    } finally {
      gcsSpy.mockRestore();
      globalThis.MutationObserver = origMutationObserver;
    }
  });

  test("skips pushing theme and context updates to hidden tabs until reactivated while still honoring ready requests", async () => {
    const tab = makeTab(0);
    const { container, rerender } = render(
      <ExtensionTabHost
        tab={tab}
        contribution={contribution}
        active
        workspaceRoot="/repo-1"
        sessionKey="s-1"
      />,
    );
    const iframe = container.querySelector("iframe")!;
    const postMessage = vi.spyOn(iframe.contentWindow!, "postMessage");
    postMessage.mockClear();

    // Hide the tab: delivers the single visible=false transition
    rerender(
      <ExtensionTabHost
        tab={tab}
        contribution={contribution}
        active={false}
        workspaceRoot="/repo-1"
        sessionKey="s-1"
      />,
    );
    expect(postMessage).toHaveBeenCalledTimes(1);
    expect(postMessage.mock.calls[0]![0]).toMatchObject({ visible: false });
    postMessage.mockClear();

    // While hidden, context and theme changes must not push updates
    rerender(
      <ExtensionTabHost
        tab={tab}
        contribution={contribution}
        active={false}
        workspaceRoot="/repo-2"
        sessionKey="s-2"
      />,
    );
    await act(async () => {
      document.documentElement.className = "dark";
      await Promise.resolve();
    });
    expect(postMessage).not.toHaveBeenCalled();

    // Explicit ready handshake while hidden must still force-reply
    act(() => {
      window.dispatchEvent(
        new MessageEvent("message", {
          source: iframe.contentWindow,
          data: { type: SPIRIT_EXTENSION_TAB_READY_REQUEST, ...tab },
        }),
      );
    });
    expect(postMessage).toHaveBeenCalledTimes(1);
    expect(postMessage.mock.calls[0]![0]).toMatchObject({
      visible: false,
      workspaceRoot: "/repo-2",
      sessionKey: "s-2",
      theme: { htmlClassName: "dark" },
    });
    postMessage.mockClear();

    // Reactivating pushes the latest accumulated state
    rerender(
      <ExtensionTabHost
        tab={tab}
        contribution={contribution}
        active
        workspaceRoot="/repo-3"
        sessionKey="s-3"
      />,
    );
    expect(postMessage).toHaveBeenCalledTimes(1);
    expect(postMessage.mock.calls[0]![0]).toMatchObject({
      visible: true,
      workspaceRoot: "/repo-3",
      sessionKey: "s-3",
      theme: { htmlClassName: "dark" },
    });
  });
});
