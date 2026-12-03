/** @vitest-environment jsdom */

import "../components/setup";

import { act, render, type RenderResult } from "@testing-library/react";
import { expect, test, vi } from "vitest";

import { ExtensionTabHost } from "@/components/extension-tab-host";
import { EXTENSION_WEBVIEW_WEBPREFERENCES } from "@/hooks/useExtensionWebViewBridge";
import { SPIRIT_EXTENSION_WEB_VIEW_REQUEST } from "@/lib/extension-tab-frame";

const tab = {
  id: "instance-1",
  kind: "extension" as const,
  extensionId: "personal/demo",
  contributionId: "browser",
  instanceId: "instance-1",
  channelId: "channel-1",
  scope: { kind: "window-shared" as const },
};
const contribution = {
  id: "browser",
  name: "Browser",
  path: "browser.html",
  icon: { type: "spirit" as const, name: "globe" },
  defaultScope: "window-shared" as const,
};
const nativeState = {
  viewId: "view-1",
  url: "about:blank",
  title: "",
  isLoading: false,
  canGoBack: false,
  canGoForward: false,
};

function dispatchNative(iframe: HTMLIFrameElement, data: Record<string, unknown>) {
  act(() => {
    window.dispatchEvent(
      new MessageEvent("message", { data: { ...tab, ...data }, source: iframe.contentWindow }),
    );
  });
}

function mockFrameLayout(iframe: HTMLIFrameElement) {
  Object.defineProperties(iframe, {
    clientWidth: { configurable: true, value: 400 },
    clientHeight: { configurable: true, value: 400 },
    offsetLeft: { configurable: true, value: 0 },
    offsetTop: { configurable: true, value: 0 },
  });
}

async function attachRenderedWebview(rendered: RenderResult) {
  await act(async () => {
    await Promise.resolve();
  });
  const webview = rendered.container.querySelector("webview") as SpiritWebviewTag | null;
  expect(webview).not.toBeNull();
  Object.defineProperty(webview!, "getWebContentsId", {
    configurable: true,
    value: () => 42,
  });
  await act(async () => {
    webview!.dispatchEvent(new Event("did-attach"));
    await Promise.resolve();
    await Promise.resolve();
  });
  return webview!;
}

test("native create mounts a clipped DOM webview and attaches its owned guest", async () => {
  const onWebView = vi.fn().mockImplementation(async () => nativeState);
  const rendered = render(
    <ExtensionTabHost tab={tab} contribution={contribution} active onWebView={onWebView} />,
  );
  const iframe = rendered.container.querySelector("iframe")!;
  mockFrameLayout(iframe);
  const postMessage = vi.spyOn(iframe.contentWindow!, "postMessage");
  dispatchNative(iframe, {
    type: SPIRIT_EXTENSION_WEB_VIEW_REQUEST,
    requestId: "native-1",
    operation: "create",
    localRect: { x: -20, y: 30, width: 240, height: 450 },
    visible: true,
    url: "http://127.0.0.1:4173",
  });
  const webview = await attachRenderedWebview(rendered);

  expect(onWebView).toHaveBeenCalledWith({
    operation: "create",
    extensionId: tab.extensionId,
    contributionId: tab.contributionId,
    instanceId: tab.instanceId,
    url: "http://127.0.0.1:4173",
  });
  expect(onWebView).toHaveBeenCalledWith({
    operation: "attach",
    viewId: "view-1",
    guestWebContentsId: 42,
  });
  expect(webview.getAttribute("partition")).toBe("extension-webview-view-1");
  expect(webview.getAttribute("webpreferences")).toBe(EXTENSION_WEBVIEW_WEBPREFERENCES);
  expect(webview.style).toMatchObject({
    left: "0px",
    top: "30px",
    width: "220px",
    height: "370px",
    visibility: "visible",
  });
  expect(postMessage).toHaveBeenCalledWith(
    expect.objectContaining({
      requestId: "native-1",
      ok: true,
      result: expect.objectContaining({ viewId: "view-1", state: nativeState }),
    }),
    "*",
  );

  dispatchNative(iframe, {
    type: SPIRIT_EXTENSION_WEB_VIEW_REQUEST,
    requestId: "native-bounds",
    operation: "bounds",
    viewId: "view-1",
    localRect: { x: 390, y: 20, width: 100, height: 80 },
    visible: true,
  });
  await act(async () => {
    await Promise.resolve();
  });
  expect(webview.style).toMatchObject({
    left: "390px",
    top: "20px",
    width: "10px",
    height: "80px",
    visibility: "visible",
  });
  expect(onWebView.mock.calls.some(([request]) => request.operation === "bounds")).toBe(false);
});

test("an automated hidden view stays painted, transparent and inert", async () => {
  const onWebView = vi.fn().mockImplementation(async () => nativeState);
  let emit: (event: Record<string, unknown>) => void = () => {};
  const rendered = render(
    <ExtensionTabHost
      tab={tab}
      contribution={contribution}
      active
      onWebView={onWebView}
      subscribeWebViewEvents={(callback) => {
        emit = callback as typeof emit;
        return () => {};
      }}
    />,
  );
  const iframe = rendered.container.querySelector("iframe")!;
  mockFrameLayout(iframe);
  dispatchNative(iframe, {
    type: SPIRIT_EXTENSION_WEB_VIEW_REQUEST,
    requestId: "native-1",
    operation: "create",
    localRect: { x: 0, y: 0, width: 300, height: 200 },
    visible: true,
    url: "http://127.0.0.1:4173",
  });
  const webview = await attachRenderedWebview(rendered);
  const hide = (requestId: string) => {
    dispatchNative(iframe, {
      type: SPIRIT_EXTENSION_WEB_VIEW_REQUEST,
      requestId,
      operation: "bounds",
      viewId: "view-1",
      localRect: { x: 0, y: 0, width: 300, height: 200 },
      visible: false,
    });
  };
  const automation = (automated: boolean) => {
    act(() => {
      emit({ ...tab, kind: "automation", viewId: "view-1", automated, windowId: "w" });
    });
  };

  hide("hide-1");
  expect(webview.style.visibility).toBe("hidden");

  automation(true);
  expect(webview.style).toMatchObject({
    position: "fixed",
    width: "300px",
    height: "200px",
    visibility: "visible",
    opacity: "0",
    pointerEvents: "none",
  });

  automation(false);
  expect(webview.style).toMatchObject({ position: "", opacity: "", visibility: "hidden" });
});

test("native operations clean up the owned DOM guest on unmount", async () => {
  const onWebView = vi.fn().mockImplementation(async () => nativeState);
  const rendered = render(
    <ExtensionTabHost tab={tab} contribution={contribution} active onWebView={onWebView} />,
  );
  const iframe = rendered.container.querySelector("iframe")!;
  mockFrameLayout(iframe);
  dispatchNative(iframe, {
    type: SPIRIT_EXTENSION_WEB_VIEW_REQUEST,
    requestId: "native-1",
    operation: "create",
    localRect: { x: 0, y: 0, width: 100, height: 100 },
    visible: true,
  });
  const webview = await attachRenderedWebview(rendered);
  expect(webview.isConnected).toBe(true);

  rendered.unmount();
  expect(webview.isConnected).toBe(false);
  expect(onWebView).toHaveBeenCalledWith({ operation: "destroy", viewId: "view-1" });
});

test("native create rejects a missing host API without mounting a webview", async () => {
  const rendered = render(<ExtensionTabHost tab={tab} contribution={contribution} active />);
  const iframe = rendered.container.querySelector("iframe")!;
  const postMessage = vi.spyOn(iframe.contentWindow!, "postMessage");
  dispatchNative(iframe, {
    type: SPIRIT_EXTENSION_WEB_VIEW_REQUEST,
    requestId: "native-1",
    operation: "create",
    localRect: { x: 0, y: 0, width: 100, height: 100 },
  });
  await act(async () => {
    await Promise.resolve();
  });
  expect(rendered.container.querySelector("webview")).toBeNull();
  expect(postMessage).toHaveBeenCalledWith(
    expect.objectContaining({ requestId: "native-1", ok: false }),
    "*",
  );
});

test("native create supports persistent partitions and embedded DevTools lifecycle", async () => {
  const onWebView = vi.fn().mockImplementation(async (request) => {
    if (request.operation === "attachDevTools") return { opened: true };
    return nativeState;
  });
  const rendered = render(
    <ExtensionTabHost tab={tab} contribution={contribution} active onWebView={onWebView} />,
  );
  const iframe = rendered.container.querySelector("iframe")!;
  mockFrameLayout(iframe);
  dispatchNative(iframe, {
    type: SPIRIT_EXTENSION_WEB_VIEW_REQUEST,
    requestId: "native-create",
    operation: "create",
    localRect: { x: 0, y: 0, width: 200, height: 300 },
    visible: true,
    url: "http://127.0.0.1:4173",
    partition: "tab-abc",
    navigationPolicy: "same-origin",
  });
  const pageWebview = await attachRenderedWebview(rendered);
  expect(pageWebview.getAttribute("partition")).toBe("persist:spirit-ext-personal_demo-tab-abc");
  expect(onWebView).toHaveBeenCalledWith(
    expect.objectContaining({
      operation: "create",
      partition: "tab-abc",
      navigationPolicy: "same-origin",
    }),
  );

  dispatchNative(iframe, {
    type: SPIRIT_EXTENSION_WEB_VIEW_REQUEST,
    requestId: "native-dt-open",
    operation: "openDevTools",
    viewId: "view-1",
    localRect: { x: 204, y: 0, width: 196, height: 300 },
    visible: true,
  });
  await act(async () => {
    await Promise.resolve();
  });
  const dtWebview = rendered.container.querySelector(
    'webview[data-extension-web-view-devtools-for="view-1"]',
  ) as SpiritWebviewTag | null;
  expect(dtWebview).not.toBeNull();
  Object.defineProperty(dtWebview!, "getWebContentsId", { configurable: true, value: () => 43 });
  Object.defineProperty(dtWebview!, "executeJavaScript", {
    configurable: true,
    value: vi.fn(async () => undefined),
  });
  await act(async () => {
    dtWebview!.dispatchEvent(new Event("did-attach"));
    await Promise.resolve();
    await Promise.resolve();
  });
  expect(onWebView).toHaveBeenCalledWith({
    operation: "attachDevTools",
    viewId: "view-1",
    devtoolsGuestWebContentsId: 43,
  });

  dispatchNative(iframe, {
    type: SPIRIT_EXTENSION_WEB_VIEW_REQUEST,
    requestId: "native-dt-close",
    operation: "closeDevTools",
    viewId: "view-1",
  });
  await act(async () => {
    await Promise.resolve();
  });
  expect(dtWebview!.isConnected).toBe(false);
  expect(onWebView).toHaveBeenCalledWith({ operation: "closeDevTools", viewId: "view-1" });
});
