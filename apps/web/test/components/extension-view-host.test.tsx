/** @vitest-environment jsdom */
import "./setup";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { ExtensionViewHost } from "@/components/extension-view-host";
import {
  EXTENSION_PAGE_READY,
  EXTENSION_PAGE_REQUEST,
  EXTENSION_PAGE_RESULT,
  EXTENSION_WINDOW_OVERLAY_REVOKED,
  EXTENSION_PAGE_SIZE,
  EXTENSION_PAGE_ERROR,
  EXTENSION_PAGE_CLOSE,
  EXTENSION_PAGE_CLOSED,
} from "@/lib/extension-page-frame";
import { ExtensionUiGrantProvider } from "@/contexts/extension-ui-grant-context";
import {
  closeAllOpenExtensionViews,
  openExtensionView,
  updateOpenExtensionView,
} from "@/lib/extension-view-runtime";

afterEach(() => {
  closeAllOpenExtensionViews();
  vi.useRealTimers();
});
const identity = {
  extensionId: "built-in/demo",
  contributionId: "main",
  instanceId: "request-1",
  channelId: "channel-1",
};
function open(
  chrome?: "default" | "close-only" | "none",
  height?: number,
  onRequest?: () => Promise<unknown>,
) {
  let result: Promise<unknown>;
  act(() => {
    result = openExtensionView({
      requestId: identity.instanceId,
      channelId: identity.channelId,
      extensionId: identity.extensionId,
      viewId: identity.contributionId,
      title: "Demo",
      chrome,
      height,
      params: { step: 1 },
    });
  });
  render(<ExtensionViewHost onRequest={onRequest} />);
  return { frame: document.querySelector("iframe")!, result: result! };
}
function message(
  frame: HTMLIFrameElement,
  type: string,
  extra: Record<string, unknown> = {},
  source = frame.contentWindow,
) {
  act(() => {
    window.dispatchEvent(
      new MessageEvent("message", {
        source,
        data: { ...identity, type, ...extra },
      }),
    );
  });
}
test("View loads a packaged document with scripts-only sandbox", () => {
  const { frame } = open();
  expect(frame.getAttribute("sandbox")).toBe("allow-scripts");
  expect(frame.src).toContain("/view/built-in%2Fdemo/main/request-1/index.html");
  expect(frame.getAttribute("srcdoc")).toBeNull();
});
test("state updates preserve the iframe, identity and ready state", () => {
  const { frame } = open();
  message(frame, EXTENSION_PAGE_READY);
  act(() => updateOpenExtensionView(identity.instanceId, { step: 2 }));
  expect(document.querySelector("iframe")).toBe(frame);
  expect(frame.dataset.extensionPageState).toBe("ready");
});
test("only matching frame identities can resize or close", async () => {
  const { frame, result } = open(undefined, 360);
  message(frame, EXTENSION_PAGE_READY);
  message(frame, EXTENSION_PAGE_SIZE, { channelId: "wrong", height: 280 });
  expect(frame.style.height).toBe("160px");
  message(frame, EXTENSION_PAGE_SIZE, { height: 280 });
  expect(frame.style.height).toBe("280px");
  expect(frame.style.maxHeight).toBe("360px");
  message(frame, EXTENSION_PAGE_CLOSE, { result: { done: true } });
  expect(await result).toEqual({ done: true });
});
test("failed pages show an explicit error and a close control even with no chrome", () => {
  const { frame } = open("none");
  message(frame, EXTENSION_PAGE_ERROR);
  expect(screen.getByRole("alert")).toBeTruthy();
  expect(document.querySelector("[data-slot='dialog-close']")).toBeTruthy();
  expect(frame.dataset.extensionPageState).toBe("error");
});
test("timeout is failure, never a blank successful view", () => {
  vi.useFakeTimers();
  const { frame } = open();
  act(() => vi.advanceTimersByTime(10_000));
  expect(frame.dataset.extensionPageState).toBe("error");
  expect(screen.getByRole("alert")).toBeTruthy();
});
test("Web Host async UI grant posts EXTENSION_PAGE_CLOSED when closed after frameSrc resolves", async () => {
  let resolveGrant: (value: { url: string; expiresAt: number }) => void = () => {};
  const requestGrant = vi.fn(
    () =>
      new Promise<{ url: string; expiresAt: number }>((resolve) => {
        resolveGrant = resolve;
      }),
  );

  act(() => {
    void openExtensionView({
      requestId: identity.instanceId,
      channelId: identity.channelId,
      extensionId: identity.extensionId,
      viewId: identity.contributionId,
      title: "Demo",
    });
  });

  render(
    <ExtensionUiGrantProvider requestGrant={requestGrant}>
      <ExtensionViewHost />
    </ExtensionUiGrantProvider>,
  );

  expect(document.querySelector("iframe")).toBeNull();
  await act(async () => {
    resolveGrant({
      url: "/api/extension-ui/s/tok-123/index.html",
      expiresAt: Date.now() + 60_000,
    });
  });

  const frame = document.querySelector("iframe")!;
  expect(frame).toBeTruthy();
  const postMessage = vi.spyOn(frame.contentWindow!, "postMessage");
  act(() => closeAllOpenExtensionViews());

  await vi.waitFor(() =>
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: EXTENSION_PAGE_CLOSED, ...identity }),
      "*",
    ),
  );
  postMessage.mockRestore();
});
test("shows loading status while pending and lets users retry after an error", () => {
  const { frame } = open();
  expect(screen.getByRole("status").textContent).toContain("Loading");

  message(frame, EXTENSION_PAGE_ERROR);
  expect(screen.queryByRole("status")).toBeNull();
  expect(screen.getByRole("alert")).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.getByRole("status")).toBeTruthy();

  const retriedFrame = document.querySelector("iframe")!;
  expect(retriedFrame).not.toBe(frame);
  expect(retriedFrame.dataset.extensionPageState).toBe("loading");

  message(retriedFrame, EXTENSION_PAGE_READY);
  expect(screen.queryByRole("status")).toBeNull();
  expect(retriedFrame.dataset.extensionPageState).toBe("ready");
});

test("a replacement document cannot revive a View channel before or after retry", () => {
  const onRequest = vi.fn(async () => null);
  const { frame } = open(undefined, undefined, onRequest);
  const previous = frame.contentWindow;
  const sendLate = () => {
    message(frame, EXTENSION_PAGE_READY, {}, previous);
    message(frame, EXTENSION_PAGE_REQUEST, { requestId: "late", method: "list" }, previous);
  };
  fireEvent.load(frame);
  message(frame, EXTENSION_PAGE_READY);
  fireEvent.load(frame);
  expect(frame.isConnected).toBe(false);
  sendLate();
  expect(screen.getByRole("alert")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  sendLate();
  expect(onRequest).not.toHaveBeenCalled();
  const retried = document.querySelector("iframe")!;
  expect(retried.dataset.extensionPageState).toBe("loading");
  message(retried, EXTENSION_PAGE_READY);
  expect(retried.dataset.extensionPageState).toBe("ready");
});

test("a window overlay preserves the View's embedded size and closing revokes it before unmount", () => {
  const { frame } = open("default", 360);
  const post = vi.spyOn(frame.contentWindow!, "postMessage");
  const revokedHeights: string[] = [];
  post.mockImplementation((data) => {
    if (data.type === EXTENSION_WINDOW_OVERLAY_REVOKED) revokedHeights.push(frame.style.height);
  });
  Object.assign(frame, { showPopover: vi.fn(), hidePopover: vi.fn() });
  Object.defineProperty(navigator, "userActivation", {
    value: { isActive: true },
    configurable: true,
  });
  try {
    message(frame, EXTENSION_PAGE_READY);
    message(frame, EXTENSION_PAGE_SIZE, { height: 280 });
    frame.focus();
    const request = () => {
      message(frame, EXTENSION_PAGE_REQUEST, {
        requestId: "open",
        method: "host.requestWindowOverlay",
      });
      const reply = post.mock.calls.at(-1)?.[0];
      expect(reply).toMatchObject({ type: EXTENSION_PAGE_RESULT, result: expect.any(String) });
      return reply.result;
    };
    const id = request();
    message(frame, EXTENSION_PAGE_SIZE, { height: 800 });
    message(frame, EXTENSION_PAGE_REQUEST, {
      requestId: "close",
      method: "host.releaseWindowOverlay",
      params: { id },
    });
    expect(frame.style.height).toBe("280px");
    expect(frame.style.maxHeight).toBe("360px");
    request();
    fireEvent.blur(frame);
    expect(revokedHeights).toEqual(["280px", "280px"]);
    frame.focus();
    const next = request();
    message(frame, EXTENSION_PAGE_CLOSE);
    expect(post).toHaveBeenCalledWith(
      expect.objectContaining({ type: EXTENSION_WINDOW_OVERLAY_REVOKED, id: next }),
      "*",
    );
    expect(frame.isConnected).toBe(true);
  } finally {
    Reflect.deleteProperty(navigator, "userActivation");
  }
});
