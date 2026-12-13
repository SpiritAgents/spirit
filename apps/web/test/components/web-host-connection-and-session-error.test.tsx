/** @vitest-environment jsdom */

if (typeof globalThis.ResizeObserver === "undefined") {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

import "./setup";

import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { ThreadSidebar } from "@/components/thread-sidebar";
import {
  HostConnectionErrorScreen,
  WebHostReconnectBanner,
} from "@/components/web-host-connection-status";
import { ThreadSidebarChromeProvider } from "@/contexts/thread-sidebar-chrome-context";
import type { DesktopRuntimeCore } from "@/hooks/desktop-runtime/types";
import { useLiveUpdates } from "@/hooks/desktop-runtime/use-live-updates";
import type { HostApi } from "@/host-api";
import i18n from "@/lib/i18n";
import { TooltipProvider } from "@spiritagent/ui/tooltip";

beforeEach(async () => {
  await i18n.changeLanguage("en-US");
});

afterEach(() => {
  cleanup();
});

test("WebHostReconnectBanner renders polite status and invokes onReconnect", () => {
  const onReconnect = vi.fn();
  const { rerender } = render(<WebHostReconnectBanner busy={false} onReconnect={onReconnect} />);

  const status = screen.getByRole("status");
  expect(status.getAttribute("aria-live")).toBe("polite");
  expect(status.textContent).toContain("Connection to host lost. Reconnecting…");

  const button = screen.getByRole("button", { name: "Reconnect" }) as HTMLButtonElement;
  expect(button.disabled).toBe(false);
  fireEvent.click(button);
  expect(onReconnect).toHaveBeenCalledTimes(1);

  rerender(<WebHostReconnectBanner busy={true} onReconnect={onReconnect} />);
  expect((screen.getByRole("button", { name: "Reconnect" }) as HTMLButtonElement).disabled).toBe(
    true,
  );
});

test("HostConnectionErrorScreen renders alert details and invokes onRetry", () => {
  const onRetry = vi.fn();
  const { rerender } = render(
    <HostConnectionErrorScreen
      error="ECONNREFUSED 127.0.0.1:4123"
      busy={false}
      onRetry={onRetry}
    />,
  );

  const alert = screen.getByRole("alert");
  expect(alert.textContent).toContain("Could Not Connect to Host");
  expect(alert.textContent).toContain("ECONNREFUSED 127.0.0.1:4123");

  const retryButton = screen.getByRole("button", { name: "Retry" }) as HTMLButtonElement;
  expect(retryButton.disabled).toBe(false);
  fireEvent.click(retryButton);
  expect(onRetry).toHaveBeenCalledTimes(1);

  rerender(
    <HostConnectionErrorScreen error="ECONNREFUSED 127.0.0.1:4123" busy={true} onRetry={onRetry} />,
  );
  expect((screen.getByRole("button", { name: "Retry" }) as HTMLButtonElement).disabled).toBe(true);
});

test("useLiveUpdates exposes webHostReconnecting only after an established stream drops", () => {
  let emitHealth: ((healthy: boolean) => void) | null = null;
  const api = {
    kind: "web",
    subscribeEventStreamHealth: vi.fn((cb: (healthy: boolean) => void) => {
      emitHealth = cb;
      cb(false);
      return () => {
        emitHealth = null;
      };
    }),
    subscribeDreamUpdates: vi.fn(() => () => {}),
    subscribeAutomationsUpdates: vi.fn(() => () => {}),
    poll: vi.fn(),
    listSessions: vi.fn(async () => []),
    syncLocale: vi.fn(async () => null),
  } as unknown as HostApi;

  const core = {
    api,
    snapshot: null,
    snapshotRef: { current: null },
    settingsRef: { current: {} },
    busyActionRef: { current: "" },
    webViewingSessionIdRef: { current: "" },
    localeSwitchInFlightRef: { current: 0 },
    pendingUiLocaleRef: { current: null },
    setRuntimeError: vi.fn(),
    setWebHostAuthRequired: vi.fn(),
    setSettings: vi.fn(),
    applySnapshot: vi.fn(),
    applySessionList: vi.fn(),
    refreshSessions: vi.fn(async () => {}),
  } as unknown as DesktopRuntimeCore;

  const { result } = renderHook(() =>
    useLiveUpdates({
      core,
      commitLocaleProviderState: vi.fn(),
    }),
  );

  // Initial disconnected state before first connect must not flash a reconnecting banner
  expect(result.current.webEventStreamHealthy).toBe(false);
  expect(result.current.webHostReconnecting).toBe(false);

  act(() => {
    emitHealth?.(true);
  });
  expect(result.current.webEventStreamHealthy).toBe(true);
  expect(result.current.webHostReconnecting).toBe(false);

  act(() => {
    emitHealth?.(false);
  });
  expect(result.current.webEventStreamHealthy).toBe(false);
  expect(result.current.webHostReconnecting).toBe(true);

  act(() => {
    emitHealth?.(true);
  });
  expect(result.current.webEventStreamHealthy).toBe(true);
  expect(result.current.webHostReconnecting).toBe(false);
});

test("ThreadSidebar displays sessionsLoadError alert with working Retry action", async () => {
  let resolveRetry: (() => void) | null = null;
  const onRetryLoadSessions = vi.fn(
    () =>
      new Promise<void>((resolve) => {
        resolveRetry = resolve;
      }),
  );

  const { rerender } = render(
    <TooltipProvider>
      <ThreadSidebarChromeProvider>
        <ThreadSidebar
          narrow={false}
          sessions={[]}
          sessionsLoadError={true}
          onRetryLoadSessions={onRetryLoadSessions}
          activeSessionId={null}
          onSelectSession={vi.fn()}
          onNewThread={vi.fn()}
          onOpenSettings={vi.fn()}
        />
      </ThreadSidebarChromeProvider>
    </TooltipProvider>,
  );

  const alert = screen.getByRole("alert");
  expect(alert.textContent).toContain("Could not load threads.");

  const retryButton = screen.getByRole("button", { name: "Retry" }) as HTMLButtonElement;
  expect(retryButton.disabled).toBe(false);
  fireEvent.click(retryButton);

  expect(onRetryLoadSessions).toHaveBeenCalledTimes(1);
  expect(retryButton.disabled).toBe(true);

  await act(async () => {
    resolveRetry?.();
  });

  await waitFor(() => {
    expect(retryButton.disabled).toBe(false);
  });

  rerender(
    <TooltipProvider>
      <ThreadSidebarChromeProvider>
        <ThreadSidebar
          narrow={false}
          sessions={[]}
          sessionsLoadError={false}
          onRetryLoadSessions={onRetryLoadSessions}
          activeSessionId={null}
          onSelectSession={vi.fn()}
          onNewThread={vi.fn()}
          onOpenSettings={vi.fn()}
        />
      </ThreadSidebarChromeProvider>
    </TooltipProvider>,
  );

  expect(screen.queryByRole("alert")).toBeNull();
});
