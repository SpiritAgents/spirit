/** @vitest-environment jsdom */

import i18next from "i18next";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { cjkSpacingPlugin, FALLBACK_LANGUAGE } from "@spiritagent/i18n";
import {
  createPageI18n,
  type SpiritDesktopTabPageApi,
  type SpiritDesktopTabPageContext,
  type SpiritDesktopWebViewPageApi,
  type SpiritDesktopWebViewState,
  type SpiritDesktopWebViewsPageApi,
} from "@spiritagent/extension-toolkit/desktop-ui";
import { resources } from "../locales.js";
import { BrowserTab } from "./components/browser-tab.js";

class MockResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

function createTestI18n(locale = "en-US") {
  return createPageI18n({
    instance: i18next.createInstance(),
    resources,
    locale,
    fallbackLocale: FALLBACK_LANGUAGE,
    plugins: [cjkSpacingPlugin],
  });
}

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", MockResizeObserver);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function createContext(
  overrides?: Partial<SpiritDesktopTabPageContext>,
): SpiritDesktopTabPageContext {
  return {
    extensionId: "built-in/browser",
    contributionId: "browser",
    instanceId: "inst-1",
    channelId: "ch-1",
    initialParams: null,
    navigationRevision: 0,
    scope: { kind: "window-shared" },
    workspaceRoot: "/workspace",
    workspace: { isRepository: true, branch: "main" },
    sessionKey: "session-1",
    visible: true,
    locale: "en-US",
    theme: { htmlClassName: "", htmlStyle: "", cssText: "", useTranslucency: false },
    ...overrides,
  };
}

function createMocks() {
  let onState: ((state: SpiritDesktopWebViewState) => void) | undefined;
  let onNewWindow: ((url: string) => void) | undefined;
  let onDevToolsToggle: (() => void) | undefined;
  const currentState: SpiritDesktopWebViewState = {
    viewId: "wv-1",
    url: "http://127.0.0.1:3000/",
    title: "Local Demo",
    isLoading: false,
    canGoBack: false,
    canGoForward: false,
  };
  const webView: SpiritDesktopWebViewPageApi = {
    viewId: "wv-1",
    navigate: vi.fn(async (url: string) => {
      currentState.url = url;
      onState?.({ ...currentState });
      return { ...currentState };
    }),
    goBack: vi.fn(async () => ({ ...currentState })),
    goForward: vi.fn(async () => ({ ...currentState })),
    reload: vi.fn(async () => ({ ...currentState })),
    getState: vi.fn(async () => ({ ...currentState })),
    capture: vi.fn(async () => "data:image/png;base64,AAAA"),
    executeScript: vi.fn(async () => false),
    insertCss: vi.fn(async () => "css-1"),
    removeCss: vi.fn(async () => undefined),
    openDevTools: vi.fn(async () => undefined),
    closeDevTools: vi.fn(async () => undefined),
    setInteractive: vi.fn(),
    destroy: vi.fn(async () => undefined),
    onEvent: vi.fn((listener) => {
      onState = listener;
      return () => {
        onState = undefined;
      };
    }),
    onNewWindow: vi.fn((listener) => {
      onNewWindow = listener;
      return () => {
        onNewWindow = undefined;
      };
    }),
    onDevToolsToggle: vi.fn((listener) => {
      onDevToolsToggle = listener;
      return () => {
        onDevToolsToggle = undefined;
      };
    }),
  };
  const webViews: SpiritDesktopWebViewsPageApi = {
    create: vi.fn(async () => webView),
  };
  const page: SpiritDesktopTabPageApi = {
    ready: vi.fn(),
    mounted: vi.fn(),
    fail: vi.fn(),
    openExternal: vi.fn(async () => undefined),
    openExtensionDetails: vi.fn(async () => undefined),
    addAttachment: vi.fn(async () => undefined),
    request: vi.fn(async (method: string) => {
      if (method === "listLocalListeners") {
        return [{ port: 3000, url: "http://127.0.0.1:3000/", title: "Local Demo" }];
      }
      return { ok: true };
    }),
    onEvent: vi.fn(() => () => undefined),
    onContextChange: vi.fn(() => () => undefined),
    setChrome: vi.fn(),
  };

  return {
    page,
    webViews,
    webView,
    emitState: (patch: Partial<SpiritDesktopWebViewState>) => {
      Object.assign(currentState, patch);
      onState?.({ ...currentState });
    },
    triggerNewWindow: (url: string) => onNewWindow?.(url),
    triggerDevToolsToggle: () => onDevToolsToggle?.(),
  };
}

test("new tab lists local listeners, navigates via address bar, handles new-window and F12 DevTools", async () => {
  const i18n = await createTestI18n("en-US");
  const { page, webViews, webView, triggerNewWindow, triggerDevToolsToggle } = createMocks();
  const rendered = render(
    <I18nextProvider i18n={i18n}>
      <BrowserTab context={createContext()} page={page} webViews={webViews} />
    </I18nextProvider>,
  );

  const localButton = await rendered.findByRole("button", { name: /Local Demo/ });
  expect(localButton).toBeTruthy();

  const addressInput = rendered.getByRole("textbox", { name: "Address" });
  fireEvent.change(addressInput, { target: { value: "3000" } });
  fireEvent.keyDown(addressInput, { key: "Enter" });

  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });

  expect(webViews.create).toHaveBeenCalledWith(expect.any(HTMLElement), {
    url: "http://127.0.0.1:3000",
    partition: "inst-1",
    navigationPolicy: "same-origin",
  });
  expect(page.setChrome).toHaveBeenCalledWith({
    title: "Local Demo",
    params: { url: "http://127.0.0.1:3000/" },
  });

  act(() => {
    triggerNewWindow("https://other.example/docs");
  });
  expect(page.request).toHaveBeenCalledWith("openUrlInNewTab", {
    url: "https://other.example/docs",
  });

  await act(async () => {
    triggerDevToolsToggle();
    await Promise.resolve();
  });
  expect(webView.openDevTools).toHaveBeenCalledOnce();
  expect(rendered.getByRole("separator", { name: "Resize DevTools width" })).toBeTruthy();

  await act(async () => {
    triggerDevToolsToggle();
    await Promise.resolve();
  });
  expect(webView.closeDevTools).toHaveBeenCalledOnce();
});

test("late DevTools open resolution closes DevTools if toggled off in flight", async () => {
  const i18n = await createTestI18n("en-US");
  const { page, webViews, webView, triggerDevToolsToggle } = createMocks();
  let resolveOpen!: () => void;
  webView.openDevTools = vi.fn(
    () =>
      new Promise<void>((resolve) => {
        resolveOpen = resolve;
      }),
  );

  const rendered = render(
    <I18nextProvider i18n={i18n}>
      <BrowserTab
        context={createContext({ initialParams: { url: "http://127.0.0.1:3000/" } })}
        page={page}
        webViews={webViews}
      />
    </I18nextProvider>,
  );

  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });

  await act(async () => {
    triggerDevToolsToggle();
    await Promise.resolve();
  });
  expect(webView.openDevTools).toHaveBeenCalledOnce();

  await act(async () => {
    triggerDevToolsToggle();
    await Promise.resolve();
  });
  const callsAfterClose = (webView.closeDevTools as ReturnType<typeof vi.fn>).mock.calls.length;

  await act(async () => {
    resolveOpen();
    await Promise.resolve();
  });
  expect((webView.closeDevTools as ReturnType<typeof vi.fn>).mock.calls.length).toBe(
    callsAfterClose + 1,
  );

  // Returning to New Tab clears persisted params.
  fireEvent.click(rendered.getByRole("button", { name: "Back" }));
  expect(page.setChrome).toHaveBeenLastCalledWith({ title: "", params: null });
});

test("logs and surfaces navigation errors in alert banner and allows dismissing", async () => {
  const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  const i18n = await createTestI18n("en-US");
  const { page, webViews, webView } = createMocks();
  webView.reload = vi.fn(async () => {
    throw new Error("Connection refused");
  });

  const rendered = render(
    <I18nextProvider i18n={i18n}>
      <BrowserTab
        context={createContext({ initialParams: { url: "http://127.0.0.1:3000/" } })}
        page={page}
        webViews={webViews}
      />
    </I18nextProvider>,
  );

  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });

  await act(async () => {
    fireEvent.click(rendered.getByRole("button", { name: "Reload" }));
    await Promise.resolve();
  });

  expect(warnSpy).toHaveBeenCalledWith("[browser] reload failed:", expect.any(Error));
  const alert = rendered.getByRole("alert");
  expect(alert.textContent).toContain("Connection refused");

  fireEvent.click(rendered.getByRole("button", { name: "Dismiss Error" }));
  expect(rendered.queryByRole("alert")).toBeNull();
});

test("logs and surfaces New Tab local listener scan failures", async () => {
  const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  const i18n = await createTestI18n("en-US");
  const { page, webViews } = createMocks();
  page.request = vi.fn(async (method: string) => {
    if (method === "listLocalListeners") {
      throw new Error("Scanner offline");
    }
    if (method === "scanLocalListeners") {
      throw new Error("Refresh failed");
    }
    return { ok: true };
  });

  const rendered = render(
    <I18nextProvider i18n={i18n}>
      <BrowserTab context={createContext()} page={page} webViews={webViews} />
    </I18nextProvider>,
  );

  const initialAlert = await rendered.findByRole("alert");
  expect(initialAlert.textContent).toContain("Scanner offline");
  expect(warnSpy).toHaveBeenCalledWith("[browser] list local listeners failed:", expect.any(Error));

  await act(async () => {
    fireEvent.click(rendered.getByRole("button", { name: "Refresh" }));
    await Promise.resolve();
  });

  expect(rendered.getByRole("alert").textContent).toContain("Refresh failed");
  expect(warnSpy).toHaveBeenCalledWith("[browser] scan local listeners failed:", expect.any(Error));
});
