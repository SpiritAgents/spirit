/** @vitest-environment jsdom */

import "./setup";

import { act, fireEvent, render, screen } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, expect, test, vi } from "vitest";

import { ExtensionTabHost } from "@/components/extension-tab-host";
import { EXTENSION_PAGE_ERROR } from "@/lib/extension-page-frame";
import {
  SPIRIT_EXTENSION_TAB_CLOSED,
  SPIRIT_EXTENSION_TAB_CONTEXT,
} from "@/lib/extension-tab-frame";

const baseTab = {
  id: "instance-1",
  kind: "extension" as const,
  extensionId: "local/demo",
  contributionId: "notes",
  instanceId: "instance-1",
  channelId: "channel-1",
  scope: { kind: "window-shared" as const },
};

const contribution = {
  id: "notes",
  name: "Notes",
  path: "notes.html",
  icon: { type: "spirit" as const, name: "globe" },
  defaultScope: "window-shared" as const,
};

afterEach(() => {
  vi.restoreAllMocks();
});

test("StrictMode double-mount does not suppress SPIRIT_EXTENSION_TAB_CLOSED on real unmount", () => {
  const { container, unmount } = render(
    <StrictMode>
      <ExtensionTabHost tab={baseTab} contribution={contribution} active />
    </StrictMode>,
  );

  const iframe = container.querySelector("iframe")!;
  expect(iframe).toBeTruthy();

  const postMessage = vi.spyOn(iframe.contentWindow!, "postMessage");
  postMessage.mockClear();

  unmount();

  expect(postMessage).toHaveBeenCalledWith(
    expect.objectContaining({
      type: SPIRIT_EXTENSION_TAB_CLOSED,
      extensionId: baseTab.extensionId,
      contributionId: baseTab.contributionId,
      instanceId: baseTab.instanceId,
      channelId: baseTab.channelId,
    }),
    "*",
  );
});

test("posts SPIRIT_EXTENSION_TAB_CLOSED before the iframe is detached from the DOM", () => {
  const posted: Array<{ type?: string; connected: boolean }> = [];
  const originalDescriptor = Object.getOwnPropertyDescriptor(
    HTMLIFrameElement.prototype,
    "contentWindow",
  )!;

  // Real browsers return null for iframe.contentWindow once the iframe is removed from the DOM.
  vi.spyOn(HTMLIFrameElement.prototype, "contentWindow", "get").mockImplementation(function (
    this: HTMLIFrameElement,
  ) {
    if (!this.isConnected) {
      return null;
    }
    const target = originalDescriptor.get?.call(this);
    if (!target) {
      return null;
    }
    return {
      postMessage: (message: { type?: string }) => {
        posted.push({ type: message?.type, connected: this.isConnected });
      },
    } as unknown as Window;
  });

  const { unmount } = render(<ExtensionTabHost tab={baseTab} contribution={contribution} active />);
  posted.length = 0;

  unmount();

  expect(posted).toContainEqual({
    type: SPIRIT_EXTENSION_TAB_CLOSED,
    connected: true,
  });
});

test("retrying an errored tab notifies the old iframe before detachment and the retried iframe on unmount", () => {
  const closedByFrame = new Map<HTMLIFrameElement, Array<{ type?: string; connected: boolean }>>();
  const fakeWindows = new WeakMap<HTMLIFrameElement, Window>();
  const originalDescriptor = Object.getOwnPropertyDescriptor(
    HTMLIFrameElement.prototype,
    "contentWindow",
  )!;

  vi.spyOn(HTMLIFrameElement.prototype, "contentWindow", "get").mockImplementation(function (
    this: HTMLIFrameElement,
  ) {
    if (!this.isConnected) {
      return null;
    }
    const target = originalDescriptor.get?.call(this);
    if (!target) {
      return null;
    }
    let fakeWindow = fakeWindows.get(this);
    if (!fakeWindow) {
      fakeWindow = {
        postMessage: (message: { type?: string }) => {
          const list = closedByFrame.get(this) ?? [];
          list.push({ type: message?.type, connected: this.isConnected });
          closedByFrame.set(this, list);
        },
      } as unknown as Window;
      fakeWindows.set(this, fakeWindow);
    }
    return fakeWindow;
  });

  const { container, unmount } = render(
    <ExtensionTabHost tab={baseTab} contribution={contribution} active />,
  );

  const firstFrame = container.querySelector("iframe")!;
  act(() => {
    window.dispatchEvent(
      new MessageEvent("message", {
        data: { ...baseTab, type: EXTENSION_PAGE_ERROR },
        source: firstFrame.contentWindow,
      }),
    );
  });

  fireEvent.click(screen.getByRole("button", { name: "Retry" }));

  const secondFrame = container.querySelector("iframe")!;
  expect(secondFrame).not.toBe(firstFrame);
  expect(closedByFrame.get(firstFrame)).toContainEqual({
    type: SPIRIT_EXTENSION_TAB_CLOSED,
    connected: true,
  });

  unmount();

  expect(closedByFrame.get(secondFrame)).toContainEqual({
    type: SPIRIT_EXTENSION_TAB_CLOSED,
    connected: true,
  });
});

test("fresh tab snapshot references with identical fields do not re-subscribe events or re-post context", () => {
  const unsubscribe = vi.fn();
  const subscribeEvents = vi.fn(() => unsubscribe);

  const { container, rerender } = render(
    <ExtensionTabHost
      tab={baseTab}
      contribution={contribution}
      active
      subscribeEvents={subscribeEvents}
    />,
  );

  const iframe = container.querySelector("iframe")!;
  const postMessage = vi.spyOn(iframe.contentWindow!, "postMessage");
  postMessage.mockClear();

  rerender(
    <ExtensionTabHost
      tab={{ ...baseTab, scope: { kind: "window-shared" }, tabTitle: "Updated Title" }}
      contribution={contribution}
      active
      subscribeEvents={subscribeEvents}
    />,
  );

  expect(subscribeEvents).toHaveBeenCalledTimes(1);
  expect(unsubscribe).not.toHaveBeenCalled();
  expect(
    postMessage.mock.calls.some(
      ([msg]) => (msg as { type?: string })?.type === SPIRIT_EXTENSION_TAB_CONTEXT,
    ),
  ).toBe(false);
});
