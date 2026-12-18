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
  EXTENSION_PAGE_MODAL,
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
  return { identity, post, receive };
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
  const { receive } = channel(frame);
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
    receive(EXTENSION_PAGE_MODAL, { open: true });
    shortcut();
    expect(props.onShortcut).not.toHaveBeenCalled();
    receive(EXTENSION_PAGE_MODAL, { open: false });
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

test("window-wide dialogs require a focused frame gesture and release the viewport on blur", () => {
  const { props } = fixture();
  render(<ExtensionPageHost {...props} />);
  const frame = screen.getByTitle("Notes") as HTMLIFrameElement;
  const { post, receive } = channel(frame);
  receive(EXTENSION_PAGE_READY);
  const activation = { isActive: false };
  Object.defineProperty(navigator, "userActivation", { value: activation, configurable: true });
  try {
    frame.focus();
    receive(EXTENSION_PAGE_MODAL, { open: true });
    expect(post).not.toHaveBeenCalled();
    activation.isActive = true;
    receive(EXTENSION_PAGE_MODAL, { open: true });
    expect(post).toHaveBeenLastCalledWith(
      expect.objectContaining({
        type: EXTENSION_PAGE_VIEWPORT,
        inset: expect.any(String),
      }),
      "*",
    );
    act(() => {
      window.dispatchEvent(new Event("blur"));
    });
    expect(post).toHaveBeenLastCalledWith(
      expect.objectContaining({
        type: EXTENSION_PAGE_VIEWPORT,
        inset: undefined,
      }),
      "*",
    );
  } finally {
    Reflect.deleteProperty(navigator, "userActivation");
  }
});
