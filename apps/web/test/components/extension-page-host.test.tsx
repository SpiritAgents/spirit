/** @vitest-environment jsdom */

import "./setup";

import { act, fireEvent, render, screen } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import type { DesktopExtensionPageEvent, DesktopSnapshot } from "@spiritagent/api/types";

import { ExtensionPageHost, type ExtensionPageHostProps } from "@/components/extension-page-host";
import {
  ExtensionUiGrantProvider,
  type ExtensionUiGrantRequester,
} from "@/contexts/extension-ui-grant-context";
import {
  EXTENSION_PAGE_CLOSED,
  EXTENSION_PAGE_CONTEXT,
  EXTENSION_PAGE_EVENT,
  EXTENSION_PAGE_READY,
  EXTENSION_PAGE_READY_REQUEST,
  EXTENSION_PAGE_REQUEST,
  EXTENSION_PAGE_RESULT,
  EXTENSION_PAGE_VIEWPORT,
} from "@/lib/extension-page-frame";

function fixture(capabilities: string[] = []) {
  const extensionId = "personal/demo";
  const contributionId = "notes";
  const unsubscribe = vi.fn();
  const props = {
    page: {
      extensionId,
      contributionId,
      name: "Notes",
      version: "1.0.0",
      path: "notes.html",
      icon: { type: "spirit", name: "file" },
      capabilities,
    },
    snapshot: {
      config: { activeModel: { providerId: "demo", name: "primary" }, privateSetting: "private" },
      conversation: { approvalLevel: "default", messages: [{ text: "private" }] },
      workspaceRoot: "/repo",
      workspaceBinding: "project",
      userHomeDirectory: "/home",
      availableWorkspaces: [{ path: "/repo", label: "repo" }],
    } as unknown as DesktopSnapshot,
    runtime: {
      hostKind: "electron",
      invokeExtensionPageRequest: vi.fn(async () => ({ value: 3 })),
      subscribeExtensionPageEvents: vi.fn(
        (_callback: (event: DesktopExtensionPageEvent) => void) => unsubscribe,
      ),
      rememberWorkspaceRoot: vi.fn(async () => true),
      pickWorkspaceDirectory: vi.fn(async () => "/repo"),
      pickerModels: [],
      pickerProviders: [],
      pickerProviderCatalog: [],
      providerInstancesLoaded: true,
    },
    navigation: {
      pageRoute: "",
      handleNavigateExtensionPage: vi.fn(),
      handleForgetExtensionPageRoute: vi.fn(),
      beginSessionNavigation: vi.fn(),
      handleNewThreadWithDraft: vi.fn(async () => {}),
    },
    onShortcut: vi.fn(),
    useTranslucency: true,
    onRetry: vi.fn(),
  } satisfies ExtensionPageHostProps;
  return { props, unsubscribe };
}

function channel(frame: HTMLIFrameElement) {
  Object.assign(frame, { showPopover: vi.fn(), hidePopover: vi.fn() });
  const url = new URL(frame.src);
  const identity = {
    extensionId: "personal/demo",
    contributionId: "notes",
    instanceId: url.pathname.split("/").at(-2)!,
    channelId: url.searchParams.get("channelId")!,
  };
  function receive(
    type: string,
    data: Record<string, unknown> = {},
    source = frame.contentWindow,
    ports: MessagePort[] = [],
  ) {
    act(() => {
      window.dispatchEvent(
        new MessageEvent("message", {
          source,
          ports,
          data: { type, ...identity, ...data },
        }),
      );
    });
  }
  const post = vi.spyOn(frame.contentWindow!, "postMessage");
  const requestOverlay = () =>
    receive(EXTENSION_PAGE_REQUEST, {
      requestId: "request",
      method: "host.requestWindowOverlay",
    });
  const releaseOverlay = () =>
    receive(EXTENSION_PAGE_REQUEST, {
      requestId: "release",
      method: "host.releaseWindowOverlay",
      params: { id: post.mock.calls.at(-1)?.[0].result },
    });
  return { identity, post, receive, requestOverlay, releaseOverlay };
}

test("a page receives only declared context and retains its channel across route updates", async () => {
  const { props } = fixture();
  const { rerender } = render(<ExtensionPageHost {...props} />);
  const frame = screen.getByTitle("Notes") as HTMLIFrameElement;
  expect(frame.getAttribute("sandbox")).toBe("allow-scripts");
  const { post, identity, receive } = channel(frame);
  receive(EXTENSION_PAGE_READY_REQUEST);
  const restricted = post.mock.calls.at(-1)![0];
  expect(restricted).toMatchObject({
    type: EXTENSION_PAGE_CONTEXT,
    route: "",
    theme: { useTranslucency: true },
  });
  expect(restricted).not.toHaveProperty("models");
  expect(restricted).not.toHaveProperty("session");
  expect(restricted).not.toHaveProperty("workspaces");
  const draft = {
    requestId: "1",
    method: "host.newThread",
    params: { composerSeed: "Take notes" },
  };
  receive(EXTENSION_PAGE_REQUEST, draft);
  await act(async () => {});
  expect(post).toHaveBeenCalledWith(
    expect.objectContaining({ type: EXTENSION_PAGE_RESULT, requestId: "1", ok: false }),
    "*",
  );
  expect(props.navigation.handleNewThreadWithDraft).not.toHaveBeenCalled();

  rerender(
    <ExtensionPageHost
      {...props}
      page={{ ...props.page, capabilities: ["sessions", "models", "workspaces"] }}
      navigation={{ ...props.navigation, pageRoute: "item" }}
    />,
  );
  expect(frame).toBe(screen.getByTitle("Notes"));
  const context = post.mock.calls.at(-1)![0];
  expect(context).toMatchObject({
    ...identity,
    route: "item",
    session: { approvalLevel: "default" },
    models: { activeModel: props.snapshot.config.activeModel, pickerModelsLoaded: true },
    workspaces: { workspaceRoot: "/repo", canAdd: true },
  });
  expect(JSON.stringify(context)).not.toContain("private");
  receive(EXTENSION_PAGE_REQUEST, {
    requestId: "navigation",
    method: "host.navigate",
    params: { route: "selection", replace: true },
  });
  expect(props.navigation.handleNavigateExtensionPage).toHaveBeenCalledWith("selection", true);
  receive(EXTENSION_PAGE_REQUEST, {
    requestId: "session",
    method: "host.openSession",
    params: { sessionId: "session-1" },
  });
  expect(props.navigation.beginSessionNavigation).toHaveBeenCalledWith("session-1");
  const activation = { isActive: true };
  Object.defineProperty(navigator, "userActivation", { value: activation, configurable: true });
  try {
    frame.focus();
    receive(EXTENSION_PAGE_REQUEST, draft);
    receive(EXTENSION_PAGE_READY);
    activation.isActive = false;
    receive(EXTENSION_PAGE_REQUEST, draft);
    frame.blur();
    activation.isActive = true;
    receive(EXTENSION_PAGE_REQUEST, draft);
    expect(props.navigation.handleNewThreadWithDraft).not.toHaveBeenCalled();
    frame.focus();
    receive(EXTENSION_PAGE_REQUEST, draft);
    expect(props.navigation.handleNewThreadWithDraft).toHaveBeenCalledWith("Take notes");
  } finally {
    Reflect.deleteProperty(navigator, "userActivation");
  }
  expect(props.runtime.invokeExtensionPageRequest).not.toHaveBeenCalled();
});

test("dispatches only the mounted frame's requests and its owner's page events", async () => {
  const { props, unsubscribe } = fixture();
  const { unmount } = render(<ExtensionPageHost {...props} />);
  const { post, identity, receive } = channel(screen.getByTitle("Notes") as HTMLIFrameElement);
  const request = { requestId: "rpc", method: "notes.list", params: { filter: "active" } };
  receive(EXTENSION_PAGE_REQUEST, request, window);
  receive(EXTENSION_PAGE_REQUEST, { ...request, extensionId: "other" });
  receive(EXTENSION_PAGE_REQUEST, { ...request, channelId: "forged" });
  expect(props.runtime.invokeExtensionPageRequest).not.toHaveBeenCalled();
  receive(EXTENSION_PAGE_REQUEST, request);
  expect(props.runtime.invokeExtensionPageRequest).toHaveBeenCalledWith({
    extensionId: identity.extensionId,
    contributionId: identity.contributionId,
    instanceId: identity.instanceId,
    kind: "page",
    method: "notes.list",
    params: request.params,
  });
  await act(async () => {});
  expect(post).toHaveBeenCalledWith(
    expect.objectContaining({ type: EXTENSION_PAGE_RESULT, ok: true, result: { value: 3 } }),
    "*",
  );
  const publish = props.runtime.subscribeExtensionPageEvents.mock.calls[0]![0];
  post.mockClear();
  publish({ kind: "tab", ...identity, windowId: "main", event: "other" });
  publish({ kind: "page", extensionId: "other", event: "other" });
  expect(post).not.toHaveBeenCalled();
  publish({ kind: "page", extensionId: identity.extensionId, event: "changed" });
  expect(post).toHaveBeenCalledWith(
    expect.objectContaining({ ...identity, type: EXTENSION_PAGE_EVENT, event: "changed" }),
    "*",
  );
  unmount();
  expect(unsubscribe).toHaveBeenCalledOnce();
  expect(post).toHaveBeenLastCalledWith({ type: EXTENSION_PAGE_CLOSED, ...identity }, "*");
});

test("a late request reply and event cannot be forwarded after page teardown", async () => {
  const { props } = fixture();
  const reply = Promise.withResolvers<{ value: number }>();
  props.runtime.invokeExtensionPageRequest.mockImplementation(() => reply.promise);
  const { unmount } = render(<ExtensionPageHost {...props} />);
  const { post, identity, receive } = channel(screen.getByTitle("Notes") as HTMLIFrameElement);
  const publish = props.runtime.subscribeExtensionPageEvents.mock.calls[0]![0];
  receive(EXTENSION_PAGE_REQUEST, { requestId: "delayed", method: "list" });
  unmount();
  post.mockClear();
  publish({ kind: "page", extensionId: identity.extensionId, event: "changed" });
  await act(async () => reply.resolve({ value: 1 }));
  expect(post).not.toHaveBeenCalled();
});

test("Web Host obtains a page-scoped grant and omits native workspace picking", async () => {
  const { props } = fixture(["workspaces"]);
  const requestGrant = vi.fn<ExtensionUiGrantRequester>(async (request) => {
    if (request.kind !== "page") throw new Error("Expected a page grant.");
    return {
      url: `/api/extension-ui/s/token/page/personal%2Fdemo/notes/${request.instanceId}/index.html`,
    };
  });
  render(
    <ExtensionUiGrantProvider requestGrant={requestGrant}>
      <ExtensionPageHost {...props} runtime={{ ...props.runtime, hostKind: "web" }} />
    </ExtensionUiGrantProvider>,
  );
  const frame = (await screen.findByTitle("Notes")) as HTMLIFrameElement;
  expect(requestGrant).toHaveBeenCalledWith(
    expect.objectContaining({ kind: "page", extensionId: props.page.extensionId }),
  );
  const { post, receive } = channel(frame);
  receive(EXTENSION_PAGE_READY_REQUEST);
  expect(post.mock.calls.at(-1)![0]).toMatchObject({ workspaces: { canAdd: false } });
});

test("a replacement document loses access to its predecessor's page channel", () => {
  const { props } = fixture();
  render(<ExtensionPageHost {...props} />);
  const frame = screen.getByTitle("Notes") as HTMLIFrameElement;
  const { receive, post } = channel(frame);
  fireEvent.load(frame);
  receive(EXTENSION_PAGE_READY);
  const previous = frame.contentWindow;
  fireEvent.load(frame);
  expect(screen.queryByTitle("Notes")).toBeNull();
  expect(post).toHaveBeenCalledWith(expect.objectContaining({ type: EXTENSION_PAGE_CLOSED }), "*");
  receive(EXTENSION_PAGE_REQUEST, { requestId: "after", method: "list" }, previous);
  expect(props.runtime.invokeExtensionPageRequest).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  expect(props.onRetry).toHaveBeenCalledOnce();
});

test("only the ready, focused frame's initial shortcut port can forward an active gesture", () => {
  const { props } = fixture();
  const { unmount } = render(<ExtensionPageHost {...props} />);
  const frame = screen.getByTitle("Notes") as HTMLIFrameElement;
  const { receive, requestOverlay, releaseOverlay } = channel(frame);
  const port = { postMessage: vi.fn(), close: vi.fn(), onmessage: null } as unknown as MessagePort;
  const forged = { ...port } as MessagePort;
  const shortcut = () => port.onmessage?.(new MessageEvent("message", { data: "toggle-sidebar" }));
  const activation = { isActive: true };
  Object.defineProperty(navigator, "userActivation", { value: activation, configurable: true });
  try {
    frame.focus();
    receive(EXTENSION_PAGE_READY_REQUEST, {}, window, [forged]);
    receive(EXTENSION_PAGE_READY_REQUEST, {}, frame.contentWindow, [port]);
    receive(EXTENSION_PAGE_READY_REQUEST, {}, frame.contentWindow, [forged]);
    expect(forged.onmessage).toBeNull();
    shortcut();
    receive(EXTENSION_PAGE_READY);
    receive("spirit-extension-page-shortcut", { action: "new-session" });
    frame.blur();
    shortcut();
    frame.focus();
    activation.isActive = false;
    shortcut();
    activation.isActive = true;
    requestOverlay();
    shortcut();
    expect(props.onShortcut).not.toHaveBeenCalled();
    releaseOverlay();
    shortcut();
    expect(props.onShortcut).toHaveBeenCalledExactlyOnceWith("toggle-sidebar");
    unmount();
    expect(port.close).toHaveBeenCalledOnce();
    shortcut();
    expect(props.onShortcut).toHaveBeenCalledOnce();
  } finally {
    Reflect.deleteProperty(navigator, "userActivation");
  }
});

test("only a granted overlay may cover the title bar and sidebar without moving the underlying page", () => {
  const { props } = fixture();
  render(<ExtensionPageHost {...props} />);
  const frame = screen.getByTitle("Notes") as HTMLIFrameElement;
  const { post, receive, requestOverlay, releaseOverlay } = channel(frame);
  vi.spyOn(frame.parentElement!, "getBoundingClientRect").mockReturnValue(
    new DOMRect(200, 37, window.innerWidth - 200, window.innerHeight - 37),
  );
  fireEvent.resize(window);

  const checkViewport = (modal: boolean) => {
    expect(
      post.mock.calls.filter(([data]) => data.type === EXTENSION_PAGE_VIEWPORT).at(-1)?.[0],
    ).toEqual(
      expect.objectContaining({
        type: EXTENSION_PAGE_VIEWPORT,
        inset: "37px 0px 0px 200px",
      }),
    );
    expect(frame.style.clipPath).toBe(modal ? "" : "inset(37px 0px 0px 200px)");
  };
  Object.defineProperty(navigator, "userActivation", {
    value: { isActive: true },
    configurable: true,
  });
  try {
    receive(EXTENSION_PAGE_READY_REQUEST);
    receive(EXTENSION_PAGE_READY);
    frame.focus();
    checkViewport(false);
    requestOverlay();
    checkViewport(true);
    expect(frame.showPopover).toHaveBeenCalledOnce();
    expect(frame.popover).toBe("manual");
    expect(screen.getByTitle("Notes")).toBe(frame);
    releaseOverlay();
    checkViewport(false);
    expect(frame.hidePopover).toHaveBeenCalledOnce();
    expect(frame.hasAttribute("popover")).toBe(false);
    requestOverlay();
    act(() => {
      window.dispatchEvent(new Event("blur"));
    });
    checkViewport(false);
  } finally {
    Reflect.deleteProperty(navigator, "userActivation");
  }
});

test("overlay grants follow a focused gesture and are acknowledged after the clip commits", async () => {
  const { props } = fixture();
  const { rerender } = render(<ExtensionPageHost {...props} />);
  const frame = screen.getByTitle("Notes") as HTMLIFrameElement;
  const { post, receive, requestOverlay } = channel(frame);
  const replies: Array<[string | null, string]> = [];
  post.mockImplementation((data) => {
    if (data.type === EXTENSION_PAGE_RESULT) replies.push([data.result, frame.style.clipPath]);
  });
  const clipped = frame.style.clipPath;
  const activation = { isActive: true };
  Object.defineProperty(navigator, "userActivation", { value: activation, configurable: true });
  try {
    frame.focus();
    requestOverlay();
    receive(EXTENSION_PAGE_READY);
    frame.blur();
    requestOverlay();
    frame.focus();
    activation.isActive = false;
    requestOverlay();
    await act(async () => {});
    expect(replies).toEqual([
      [null, clipped],
      [null, clipped],
      [null, clipped],
    ]);
    activation.isActive = true;
    requestOverlay();
    await act(async () => {});
    expect(replies.at(-1)).toEqual([expect.any(String), ""]);
    rerender(
      <ExtensionPageHost {...props} navigation={{ ...props.navigation, pageRoute: "detail" }} />,
    );
    expect(screen.getByTitle("Notes")).toBe(frame);
    expect(frame.style.clipPath).toBe(clipped);
    requestOverlay();
    expect(frame.style.clipPath).toBe("");
    fireEvent(document, new Event("visibilitychange"));
    expect(frame.style.clipPath).toBe(clipped);
  } finally {
    Reflect.deleteProperty(navigator, "userActivation");
  }
});
