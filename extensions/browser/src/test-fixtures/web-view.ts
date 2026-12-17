import { vi } from "vitest";
import type {
  SpiritDesktopWebViewPageApi,
  SpiritDesktopWebViewState,
} from "@spiritagent/extension-sdk";

export function createWebViewMock(): SpiritDesktopWebViewPageApi {
  const state: SpiritDesktopWebViewState = {
    viewId: "wv-1",
    url: "http://127.0.0.1:3000/",
    title: "Home",
    isLoading: false,
    canGoBack: false,
    canGoForward: false,
  };
  return {
    viewId: "wv-1",
    navigate: vi.fn(async (url: string) => ({ ...state, url })),
    goBack: vi.fn(async () => state),
    goForward: vi.fn(async () => state),
    reload: vi.fn(async () => state),
    getState: vi.fn(async () => state),
    capture: vi.fn(async () => "data:image/png;base64,PICK"),
    executeScript: vi.fn(async () => false),
    insertCss: vi.fn(async () => "css-key-1"),
    removeCss: vi.fn(async () => undefined),
    openDevTools: vi.fn(async () => undefined),
    closeDevTools: vi.fn(async () => undefined),
    setInteractive: vi.fn(),
    destroy: vi.fn(async () => undefined),
    onEvent: vi.fn(() => () => undefined),
    onNewWindow: vi.fn(() => () => undefined),
    onDevToolsToggle: vi.fn(() => () => undefined),
  };
}
