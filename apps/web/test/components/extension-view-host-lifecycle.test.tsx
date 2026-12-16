/** @vitest-environment jsdom */

import "./setup";

import { act, fireEvent, render, screen } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, expect, test, vi } from "vitest";

import { ExtensionViewHost } from "@/components/extension-view-host";
import {
  EXTENSION_PAGE_CLOSE,
  EXTENSION_PAGE_CLOSED,
  EXTENSION_PAGE_ERROR,
} from "@/lib/extension-page-frame";
import {
  closeAllOpenExtensionViews,
  dismissOpenExtensionView,
  getOpenExtensionView,
  openExtensionView,
} from "@/lib/extension-view-runtime";
import type { DesktopExtensionListItem, DesktopPendingExtensionUi } from "@spiritagent/api/types";

const baseHostRequest: DesktopPendingExtensionUi = {
  requestId: "req-host-1",
  extensionId: "local/demo",
  viewId: "configure",
  title: "Configure Extension",
  params: { step: 1 },
};

function makeExtensionsList(title = "Configure Extension"): DesktopExtensionListItem[] {
  return [
    {
      id: "local/demo",
      displayName: "Demo Extension",
      version: "1.0.0",
      enabled: true,
      supportedHosts: ["desktop"],
      installed: true,
      desktopViews: [{ id: "configure", path: "ui/configure.html", title }],
    },
  ];
}

afterEach(async () => {
  act(() => {
    closeAllOpenExtensionViews();
  });
  await Promise.resolve();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

test("dismissed hostRequest is not reopened when props change before parent clears hostRequest, and latest onHostResult is invoked", async () => {
  const firstOnHostResult = vi.fn();
  const secondOnHostResult = vi.fn();

  const { rerender } = render(
    <ExtensionViewHost
      extensionsList={makeExtensionsList("Initial Title")}
      hostRequest={baseHostRequest}
      onHostResult={firstOnHostResult}
    />,
  );

  expect(getOpenExtensionView()?.requestId).toBe(baseHostRequest.requestId);

  // Replace onHostResult and extensionsList while the dialog is still open.
  rerender(
    <ExtensionViewHost
      extensionsList={makeExtensionsList("Updated Title")}
      hostRequest={baseHostRequest}
      onHostResult={secondOnHostResult}
    />,
  );

  // User closes/resolves the dialog via EXTENSION_PAGE_CLOSE.
  const openView = getOpenExtensionView()!;
  const frame = document.querySelector("iframe")!;
  act(() => {
    window.dispatchEvent(
      new MessageEvent("message", {
        source: frame.contentWindow,
        data: {
          extensionId: baseHostRequest.extensionId,
          contributionId: baseHostRequest.viewId,
          instanceId: baseHostRequest.requestId,
          channelId: openView.channelId,
          type: EXTENSION_PAGE_CLOSE,
          result: { accepted: true },
        },
      }),
    );
  });

  await act(async () => {
    await Promise.resolve();
  });

  // Must invoke the latest callback, never the stale initial one.
  expect(firstOnHostResult).not.toHaveBeenCalled();
  expect(secondOnHostResult).toHaveBeenCalledTimes(1);
  expect(secondOnHostResult).toHaveBeenCalledWith(baseHostRequest.requestId, { accepted: true });
  expect(getOpenExtensionView()).toBeNull();

  // Before the parent clears hostRequest, fresh props arrive (including a cloned hostRequest).
  const thirdOnHostResult = vi.fn();
  rerender(
    <ExtensionViewHost
      extensionsList={makeExtensionsList("Another Title")}
      hostRequest={{ ...baseHostRequest }}
      onHostResult={thirdOnHostResult}
    />,
  );

  // The already-handled hostRequest must stay closed.
  expect(getOpenExtensionView()).toBeNull();
  expect(thirdOnHostResult).not.toHaveBeenCalled();

  // Once parent clears hostRequest and later sends a new requestId, the new request opens normally.
  rerender(
    <ExtensionViewHost
      extensionsList={makeExtensionsList("Another Title")}
      hostRequest={null}
      onHostResult={thirdOnHostResult}
    />,
  );
  rerender(
    <ExtensionViewHost
      extensionsList={makeExtensionsList("Another Title")}
      hostRequest={{ ...baseHostRequest, requestId: "req-host-2" }}
      onHostResult={thirdOnHostResult}
    />,
  );

  expect(getOpenExtensionView()?.requestId).toBe("req-host-2");
});

test("StrictMode double-mount does not dismiss a pre-opened global extension view", async () => {
  let settled = false;
  let resolvedValue: unknown;
  let pending!: Promise<unknown>;

  act(() => {
    pending = openExtensionView({
      requestId: "strict-req-1",
      channelId: "strict-chan-1",
      extensionId: "local/demo",
      viewId: "configure",
      title: "Strict View",
    });
    void pending.then((value) => {
      settled = true;
      resolvedValue = value;
    });
  });

  const { unmount } = render(
    <StrictMode>
      <ExtensionViewHost />
    </StrictMode>,
  );

  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });

  // StrictMode simulated unmount+remount must NOT dismiss the open view.
  expect(settled).toBe(false);
  expect(getOpenExtensionView()?.requestId).toBe("strict-req-1");
  expect(document.querySelector("iframe")).toBeTruthy();

  // Real unmount cleanly dismisses the remaining open view.
  unmount();
  await act(async () => {
    await Promise.resolve();
  });

  expect(settled).toBe(true);
  expect(resolvedValue).toEqual({ dismissed: true });
  expect(getOpenExtensionView()).toBeNull();
});

test("StrictMode double-mount does not prematurely resolve a hostRequest with dismissed", async () => {
  const onHostResult = vi.fn();

  const { unmount } = render(
    <StrictMode>
      <ExtensionViewHost
        extensionsList={makeExtensionsList()}
        hostRequest={baseHostRequest}
        onHostResult={onHostResult}
      />
    </StrictMode>,
  );

  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });

  expect(onHostResult).not.toHaveBeenCalled();
  expect(getOpenExtensionView()?.requestId).toBe(baseHostRequest.requestId);

  act(() => {
    dismissOpenExtensionView(baseHostRequest.requestId);
  });
  await act(async () => {
    await Promise.resolve();
  });

  expect(onHostResult).toHaveBeenCalledTimes(1);
  expect(onHostResult).toHaveBeenCalledWith(baseHostRequest.requestId, { dismissed: true });

  unmount();
});

test("retrying a view without requestUiGrant posts EXTENSION_PAGE_CLOSED to both old and retried iframes before DOM detachment", async () => {
  const postedByFrame = new Map<HTMLIFrameElement, Array<{ type?: string; connected: boolean }>>();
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
          const list = postedByFrame.get(this) ?? [];
          list.push({ type: message?.type, connected: this.isConnected });
          postedByFrame.set(this, list);
        },
      } as unknown as Window;
      fakeWindows.set(this, fakeWindow);
    }
    return fakeWindow;
  });

  const viewIdentity = {
    extensionId: "local/demo",
    contributionId: "configure",
    instanceId: "retry-req-1",
    channelId: "retry-chan-1",
  };

  act(() => {
    void openExtensionView({
      requestId: viewIdentity.instanceId,
      channelId: viewIdentity.channelId,
      extensionId: viewIdentity.extensionId,
      viewId: viewIdentity.contributionId,
      title: "Retry View",
    });
  });

  render(<ExtensionViewHost />);

  const firstFrame = document.querySelector("iframe")!;
  expect(firstFrame).toBeTruthy();

  // Trigger error and click Retry (frameSrc and identity stay unchanged while attempt increments).
  act(() => {
    window.dispatchEvent(
      new MessageEvent("message", {
        source: firstFrame.contentWindow,
        data: { ...viewIdentity, type: EXTENSION_PAGE_ERROR },
      }),
    );
  });
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));

  const retriedFrame = document.querySelector("iframe")!;
  expect(retriedFrame).not.toBe(firstFrame);
  expect(postedByFrame.get(firstFrame)).toContainEqual({
    type: EXTENSION_PAGE_CLOSED,
    connected: true,
  });

  // Closing the view must send EXTENSION_PAGE_CLOSED to the retried iframe while still connected.
  act(() => {
    closeAllOpenExtensionViews();
  });

  await vi.waitFor(() => {
    expect(postedByFrame.get(retriedFrame)).toContainEqual({
      type: EXTENSION_PAGE_CLOSED,
      connected: true,
    });
  });
});
