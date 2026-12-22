/** @vitest-environment jsdom */

import "./setup";

import { act, fireEvent, render, screen } from "@testing-library/react";
import { expect, test, vi } from "vitest";

import { ExtensionTabHost } from "@/components/extension-tab-host";
import {
  SPIRIT_EXTENSION_TAB_READY,
  SPIRIT_EXTENSION_TAB_READY_REQUEST,
  SPIRIT_EXTENSION_TAB_REQUEST,
  SPIRIT_EXTENSION_TAB_RESULT,
  SPIRIT_EXTENSION_TAB_EVENT,
  SPIRIT_EXTENSION_TAB_CHROME,
  SPIRIT_EXTENSION_TAB_CLOSED,
} from "@/lib/extension-tab-frame";

const tab = {
  id: "instance-1",
  kind: "extension" as const,
  extensionId: "personal/demo",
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

test("extension tab uses a scripts-only sandbox and keeps its instance identity", () => {
  const { container } = render(<ExtensionTabHost tab={tab} contribution={contribution} active />);
  const iframe = container.querySelector("iframe");
  expect(iframe?.getAttribute("sandbox")).toBe("allow-scripts");
  expect(iframe?.src).toContain("/tab/personal%2Fdemo/notes/instance-1/index.html");
  expect(container.firstElementChild?.getAttribute("data-extension-tab-instance")).toBe(
    "instance-1",
  );
});

test("load failure exposes an explicit retryable error", () => {
  vi.useFakeTimers();
  try {
    const { container } = render(
      <ExtensionTabHost tab={tab} contribution={contribution} active={false} />,
    );
    expect(screen.getByRole("status").textContent).toContain("Loading");
    act(() => {
      vi.advanceTimersByTime(10_000);
    });
    expect(screen.queryByRole("status")).toBeNull();
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain(
      "Could not load Notes. Check the extension package and try again.",
    );
    act(() => {
      fireEvent.click(screen.getByText("Retry"));
    });
    expect(screen.getByRole("status")).toBeTruthy();
    expect(
      container
        .querySelector("[data-extension-tab-state]")
        ?.getAttribute("data-extension-tab-state"),
    ).toBe("loading");
  } finally {
    vi.useRealTimers();
  }
});

function dispatchFrameMessage(iframe: HTMLIFrameElement, type: string) {
  act(() => {
    window.dispatchEvent(
      new MessageEvent("message", {
        data: { type, ...tab },
        source: iframe.contentWindow,
      }),
    );
  });
}

test("the runtime ready handshake clears the loading timeout", () => {
  vi.useFakeTimers();
  try {
    const { container } = render(<ExtensionTabHost tab={tab} contribution={contribution} active />);
    dispatchFrameMessage(container.querySelector("iframe")!, SPIRIT_EXTENSION_TAB_READY);
    act(() => {
      vi.advanceTimersByTime(20_000);
    });
    expect(
      container
        .querySelector("[data-extension-tab-state]")
        ?.getAttribute("data-extension-tab-state"),
    ).toBe("ready");
  } finally {
    vi.useRealTimers();
  }
});

test("ready requests receive initial parameters, scope, visibility, and host theme", () => {
  const tabWithParams = { ...tab, initialParams: { text: "hello" } };
  const { container, rerender } = render(
    <ExtensionTabHost
      tab={tabWithParams}
      contribution={contribution}
      active
      workspaceRoot="/repo-one"
      sessionKey="session-one"
    />,
  );
  const iframe = container.querySelector("iframe")!;
  const postMessage = vi.spyOn(iframe.contentWindow!, "postMessage");
  dispatchFrameMessage(iframe, SPIRIT_EXTENSION_TAB_READY_REQUEST);
  expect(postMessage).toHaveBeenCalled();
  const [context] = postMessage.mock.calls.at(-1)!;
  expect(context).toMatchObject({
    type: "spirit-extension-page-context",
    extensionId: "personal/demo",
    contributionId: "notes",
    instanceId: "instance-1",
    initialParams: { text: "hello" },
    scope: { kind: "window-shared" },
    workspaceRoot: "/repo-one",
    sessionKey: "session-one",
    visible: true,
  });
  expect(context.theme).toHaveProperty("htmlClassName");
  expect(context.theme).toHaveProperty("htmlStyle");
  expect(context.theme).toHaveProperty("cssText");

  postMessage.mockClear();
  dispatchFrameMessage(iframe, SPIRIT_EXTENSION_TAB_READY);
  rerender(
    <ExtensionTabHost
      tab={tabWithParams}
      contribution={contribution}
      active
      workspaceRoot="/repo-two"
      sessionKey="session-two"
    />,
  );
  const [changedContext] = postMessage.mock.calls.at(-1)!;
  expect(changedContext).toMatchObject({
    workspaceRoot: "/repo-two",
    sessionKey: "session-two",
  });
});

test("page requests are identity checked and answered on the same channel", async () => {
  const onRequest = vi.fn().mockResolvedValue({ answer: 42 });
  const onChrome = vi.fn().mockResolvedValue(undefined);
  const { container } = render(
    <ExtensionTabHost
      tab={tab}
      contribution={contribution}
      active
      onRequest={onRequest}
      onChrome={onChrome}
    />,
  );
  const iframe = container.querySelector("iframe")!;
  const postMessage = vi.spyOn(iframe.contentWindow!, "postMessage");

  act(() => {
    window.dispatchEvent(
      new MessageEvent("message", {
        data: {
          ...tab,
          channelId: "forged",
          type: SPIRIT_EXTENSION_TAB_REQUEST,
          requestId: "bad",
          method: "echo",
        },
        source: iframe.contentWindow,
      }),
    );
  });
  expect(onRequest).not.toHaveBeenCalled();

  act(() => {
    window.dispatchEvent(
      new MessageEvent("message", {
        data: {
          ...tab,
          type: SPIRIT_EXTENSION_TAB_REQUEST,
          requestId: "request-1",
          method: "echo",
          params: { value: 1 },
        },
        source: iframe.contentWindow,
      }),
    );
    window.dispatchEvent(
      new MessageEvent("message", {
        data: {
          ...tab,
          type: SPIRIT_EXTENSION_TAB_CHROME,
          patch: { dirty: true, title: "Changed" },
        },
        source: iframe.contentWindow,
      }),
    );
  });
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
  expect(onRequest).toHaveBeenCalledWith({
    kind: "tab",
    extensionId: tab.extensionId,
    contributionId: tab.contributionId,
    instanceId: tab.instanceId,
    method: "echo",
    params: { value: 1 },
  });
  expect(onChrome).toHaveBeenCalledWith({
    extensionId: tab.extensionId,
    instanceId: tab.instanceId,
    patch: { dirty: true, title: "Changed" },
  });
  expect(postMessage).toHaveBeenCalledWith(
    expect.objectContaining({
      type: SPIRIT_EXTENSION_TAB_RESULT,
      requestId: "request-1",
      channelId: tab.channelId,
      ok: true,
      result: { answer: 42 },
    }),
    "*",
  );
});

test("backend events and teardown reach only the owning page channel", () => {
  let publish: ((event: unknown) => void) | undefined;
  const subscribeEvents = vi.fn((callback) => {
    publish = callback;
    return () => {};
  });
  const { container, unmount } = render(
    <ExtensionTabHost
      tab={tab}
      contribution={contribution}
      active
      subscribeEvents={subscribeEvents}
    />,
  );
  const iframe = container.querySelector("iframe")!;
  const postMessage = vi.spyOn(iframe.contentWindow!, "postMessage");
  act(() => {
    publish?.({
      kind: "tab",
      windowId: "main",
      extensionId: tab.extensionId,
      contributionId: tab.contributionId,
      instanceId: tab.instanceId,
      channelId: tab.channelId,
      event: "refresh",
      params: { value: 2 },
    });
  });
  expect(postMessage).toHaveBeenCalledWith(
    expect.objectContaining({
      type: SPIRIT_EXTENSION_TAB_EVENT,
      event: "refresh",
      channelId: tab.channelId,
    }),
    "*",
  );
  unmount();
  expect(postMessage).toHaveBeenCalledWith(
    expect.objectContaining({ type: SPIRIT_EXTENSION_TAB_CLOSED, channelId: tab.channelId }),
    "*",
  );
});
test("loading and retried tabs publish context without relying on the first ready request", async () => {
  const originalClasses = document.documentElement.className;
  const postMessage = vi.fn();
  const childWindow = { postMessage } as unknown as Window;
  const contentWindow = vi
    .spyOn(HTMLIFrameElement.prototype, "contentWindow", "get")
    .mockReturnValue(childWindow);
  let rendered: ReturnType<typeof render> | undefined;
  try {
    rendered = render(
      <ExtensionTabHost
        tab={{ ...tab, initialParams: { step: 1 } }}
        contribution={contribution}
        active
      />,
    );
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "spirit-extension-page-context",
        initialParams: { step: 1 },
        instanceId: tab.instanceId,
      }),
      "*",
    );
    expect(
      rendered.container
        .querySelector("[data-extension-tab-state]")
        ?.getAttribute("data-extension-tab-state"),
    ).toBe("loading");
    postMessage.mockClear();
    rendered.rerender(
      <ExtensionTabHost
        tab={{ ...tab, initialParams: { step: 2 } }}
        contribution={contribution}
        active
      />,
    );
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ initialParams: { step: 2 } }),
      "*",
    );
    postMessage.mockClear();
    const wasDark = document.documentElement.classList.contains("dark");
    await act(async () => {
      document.documentElement.classList.toggle("dark", !wasDark);
    });
    const context = postMessage.mock.calls.at(-1)?.[0];
    expect(context?.theme.htmlClassName.includes("dark")).toBe(!wasDark);
    dispatchFrameMessage(
      rendered.container.querySelector("iframe")!,
      "spirit-extension-page-error",
    );
    postMessage.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "spirit-extension-page-context",
        initialParams: { step: 2 },
      }),
      "*",
    );
    expect(
      rendered.container
        .querySelector("[data-extension-tab-state]")
        ?.getAttribute("data-extension-tab-state"),
    ).toBe("loading");
  } finally {
    rendered?.unmount();
    document.documentElement.className = originalClasses;
    contentWindow.mockRestore();
  }
});

test("Composer attachments require capability and an active page; host binds their source", async () => {
  const onAttachment = vi.fn();
  const onRequest = vi.fn();
  const { container, rerender } = render(
    <ExtensionTabHost
      tab={tab}
      contribution={contribution}
      active
      onAttachment={onAttachment}
      onRequest={onRequest}
    />,
  );
  const frame = container.querySelector("iframe")!;
  const attach = () =>
    act(() => {
      window.dispatchEvent(
        new MessageEvent("message", {
          source: frame.contentWindow,
          data: {
            ...tab,
            type: SPIRIT_EXTENSION_TAB_REQUEST,
            requestId: "attachment",
            method: "host.composer.attach",
            params: {
              kind: "fileSnippet",
              filePath: "page.ts",
              lineStart: 1,
              lineEnd: 2,
              selectedText: "selected",
              sourceTabId: "forged",
            },
          },
        }),
      );
    });
  attach();
  expect(onAttachment).not.toHaveBeenCalled();
  rerender(
    <ExtensionTabHost
      tab={tab}
      contribution={contribution}
      active
      allowComposerAttachments
      onAttachment={onAttachment}
      onRequest={onRequest}
    />,
  );
  attach();
  expect(onAttachment).toHaveBeenCalledOnce();
  expect(onAttachment.mock.calls[0][0].attachment.sourceTabId).toBe(tab.id);
  expect(onRequest).not.toHaveBeenCalled();
  rerender(
    <ExtensionTabHost
      tab={tab}
      contribution={contribution}
      active={false}
      allowComposerAttachments
      onAttachment={onAttachment}
    />,
  );
  attach();
  expect(onAttachment).toHaveBeenCalledOnce();
});

test("a fresh tab-object identity does not post a spurious close into the iframe", () => {
  const { container, rerender, unmount } = render(
    <ExtensionTabHost tab={tab} contribution={contribution} active />,
  );
  const iframe = container.querySelector("iframe")!;
  const posted: string[] = [];
  vi.spyOn(iframe.contentWindow!, "postMessage").mockImplementation((message: unknown) => {
    posted.push((message as { type?: string }).type ?? "<?>");
  });

  // The daemon echoes tab snapshots back with fresh object identities on every sync.
  rerender(<ExtensionTabHost tab={{ ...tab }} contribution={contribution} active />);

  expect(posted).not.toContain(SPIRIT_EXTENSION_TAB_CLOSED);

  unmount();
  expect(posted.filter((type) => type === SPIRIT_EXTENSION_TAB_CLOSED)).toHaveLength(1);
});

test("a replacement document cannot revive a tab channel before or after retry", () => {
  const onRequest = vi.fn(async () => null);
  const { container } = render(
    <ExtensionTabHost tab={tab} contribution={contribution} active onRequest={onRequest} />,
  );
  const frame = container.querySelector("iframe")!;
  const previous = frame.contentWindow;
  const sendLate = (type: string) => {
    act(() => {
      window.dispatchEvent(
        new MessageEvent("message", {
          source: previous,
          data: { ...tab, type, requestId: "late", method: "list" },
        }),
      );
    });
  };
  fireEvent.load(frame);
  dispatchFrameMessage(frame, SPIRIT_EXTENSION_TAB_READY);
  fireEvent.load(frame);
  expect(frame.isConnected).toBe(false);
  sendLate(SPIRIT_EXTENSION_TAB_READY);
  sendLate(SPIRIT_EXTENSION_TAB_REQUEST);
  expect(screen.getByRole("alert")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  sendLate(SPIRIT_EXTENSION_TAB_READY);
  sendLate(SPIRIT_EXTENSION_TAB_REQUEST);
  expect(onRequest).not.toHaveBeenCalled();
  expect(screen.getByRole("status")).toBeTruthy();
  dispatchFrameMessage(container.querySelector("iframe")!, SPIRIT_EXTENSION_TAB_READY);
  expect(screen.queryByRole("status")).toBeNull();
});

test("overlay grants are exclusive and bound to a single visible tab and navigation", () => {
  const tabs = [tab, { ...tab, id: "two", instanceId: "two", channelId: "other" }];
  const hosts = (active: boolean, navigationRevision = 0) =>
    tabs.map((item, i) => (
      <ExtensionTabHost
        key={item.id}
        tab={{ ...item, navigationRevision }}
        contribution={contribution}
        active={i === 0 || active}
      />
    ));
  const { container, rerender } = render(<>{hosts(false)}</>);
  const frames = Array.from(container.querySelectorAll("iframe"));
  const replies = frames.map((frame) => vi.spyOn(frame.contentWindow!, "postMessage"));
  const send = (i: number, type: string, method?: string, id?: string) => {
    act(() => {
      window.dispatchEvent(
        new MessageEvent("message", {
          source: frames[i]!.contentWindow,
          data: { ...tabs[i], type, requestId: "overlay", method, params: { id } },
        }),
      );
    });
    return replies[i]!.mock.calls.at(-1)?.[0];
  };
  const request = (i: number) =>
    send(i, SPIRIT_EXTENSION_TAB_REQUEST, "host.requestWindowOverlay").result;
  const release = (i: number, id: string) =>
    send(i, SPIRIT_EXTENSION_TAB_REQUEST, "host.releaseWindowOverlay", id);
  let focused = frames[1]!;
  // Simulate focus changing before the outgoing frame's blur is delivered.
  const focus = vi.spyOn(document, "activeElement", "get").mockImplementation(() => focused);
  const windowFocus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  Object.defineProperty(navigator, "userActivation", {
    value: { isActive: true },
    configurable: true,
  });
  try {
    frames.forEach((frame, i) => {
      Object.assign(frame, { showPopover: vi.fn(), hidePopover: vi.fn() });
      send(i, SPIRIT_EXTENSION_TAB_READY);
    });
    expect(request(1)).toBeNull();
    rerender(<>{hosts(true)}</>);
    const first = request(1);
    expect(first).toEqual(expect.any(String));
    focused = frames[0]!;
    expect(request(0)).toBeNull();
    release(0, first);
    expect(request(0)).toBeNull();
    rerender(<>{hosts(false)}</>);
    const second = request(0);
    expect(second).toEqual(expect.any(String));
    release(0, second);
    const third = request(0);
    expect(third).not.toEqual(second);
    release(0, second);
    expect(request(0)).toBeNull();
    rerender(<>{hosts(false, 1)}</>);
    expect(request(0)).toEqual(expect.any(String));
    fireEvent.load(frames[0]!);
    expect(request(0)).toBeNull();
    fireEvent.blur(frames[0]!);
    windowFocus.mockReturnValue(false);
    expect(request(0)).toBeNull();
    windowFocus.mockReturnValue(true);
    expect(request(0)).toEqual(expect.any(String));
    fireEvent.load(frames[0]!);
    expect(frames[0]!.isConnected).toBe(false);
    expect(screen.getByRole("alert")).toBeTruthy();
  } finally {
    focus.mockRestore();
    windowFocus.mockRestore();
    Reflect.deleteProperty(navigator, "userActivation");
  }
});
