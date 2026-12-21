/** @vitest-environment jsdom */

import "./setup";

import { createRef, useLayoutEffect } from "react";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";

const dreamCardRenderStates: Array<{ loading: boolean; itemsCount: number }> = [];

vi.mock("@/components/dream-graph-card", () => ({
  DreamGraphCard: ({ loading, items }: { loading: boolean; items: unknown[] }) => {
    dreamCardRenderStates.push({ loading, itemsCount: items.length });
    return <div data-testid="dream-graph-card" data-loading={String(loading)} />;
  },
}));

import { DreamSettingsPanel } from "@/components/settings/panels/dream-settings-panel";
import { McpsSettingsPanel } from "@/components/settings/panels/mcps-settings-panel";
import type { SettingsFormState } from "@/components/settings/types";
import {
  ThreadSidebarChromeProvider,
  type ThreadSidebarChromeApi,
} from "@/contexts/thread-sidebar-chrome-context";
import { WorkspaceToolsChromeProvider } from "@/contexts/workspace-tools-chrome-context";
import { AppearanceProvider } from "@/hooks/useAppearance";
import { spiritAgentBrandIconSrc } from "@/lib/brand-icon";
import type { DesktopSnapshot } from "@spiritagent/api/types";
import { product } from "@spiritagent/product";

afterEach(() => {
  cleanup();
  dreamCardRenderStates.length = 0;
});

function makeMcpSnapshot(
  servers: Array<{ name: string; scope: "user" | "workspace"; enabled: boolean }>,
): DesktopSnapshot {
  return {
    workspaceBinding: "workspace",
    mcpServers: servers.map((server) => ({
      ...server,
      transportType: "stdio",
      endpoint: "mcp-server",
    })),
  } as unknown as DesktopSnapshot;
}

test("McpsSettingsPanel inspects each enabled server independently without interrupting in-flight inspections on list updates", async () => {
  let resolveAlpha!: (value: {
    serverTitle?: string;
    toolsCount: number;
    resourcesCount: number;
    promptsCount: number;
  }) => void;
  let resolveBeta!: (value: {
    serverTitle?: string;
    toolsCount: number;
    resourcesCount: number;
    promptsCount: number;
  }) => void;

  const inspectMock = vi.fn().mockImplementation((name: string) => {
    if (name === "alpha") {
      return new Promise((resolve) => {
        resolveAlpha = resolve;
      });
    }
    return new Promise((resolve) => {
      resolveBeta = resolve;
    });
  });

  const { rerender } = render(
    <McpsSettingsPanel
      snapshot={makeMcpSnapshot([{ name: "alpha", scope: "workspace", enabled: true }])}
      mcpsBusy={false}
      onAddMcpServer={vi.fn()}
      onDeleteMcpServer={vi.fn()}
      onInspectMcpServer={inspectMock}
    />,
  );

  await waitFor(() => expect(inspectMock).toHaveBeenCalledTimes(1));
  expect(inspectMock).toHaveBeenCalledWith("alpha");

  // Adding a second server and swapping callback identity must not abort or re-inspect alpha
  const nextInspectMock = vi.fn().mockImplementation((name: string) => inspectMock(name));
  rerender(
    <McpsSettingsPanel
      snapshot={makeMcpSnapshot([
        { name: "alpha", scope: "workspace", enabled: true },
        { name: "beta", scope: "user", enabled: true },
      ])}
      mcpsBusy={false}
      onAddMcpServer={vi.fn()}
      onDeleteMcpServer={vi.fn()}
      onInspectMcpServer={nextInspectMock}
    />,
  );

  await waitFor(() => expect(nextInspectMock).toHaveBeenCalledTimes(1));
  expect(nextInspectMock).toHaveBeenCalledWith("beta");
  expect(inspectMock).toHaveBeenCalledTimes(2);

  resolveAlpha({
    serverTitle: "Alpha Tools",
    toolsCount: 3,
    resourcesCount: 1,
    promptsCount: 0,
  });
  resolveBeta({
    serverTitle: "Beta Tools",
    toolsCount: 2,
    resourcesCount: 0,
    promptsCount: 1,
  });

  await waitFor(() => expect(screen.getByText("Alpha Tools")).toBeTruthy());
  await waitFor(() => expect(screen.getByText("Beta Tools")).toBeTruthy());
});

test("ThreadSidebarChromeProvider exposes apiRef synchronously to parent useLayoutEffect and clears it on unmount", () => {
  const apiRef = createRef<ThreadSidebarChromeApi | null>();
  const observed: { api: ThreadSidebarChromeApi | null } = { api: null };

  function ParentHost() {
    useLayoutEffect(() => {
      observed.api = apiRef.current;
    }, []);
    return (
      <WorkspaceToolsChromeProvider>
        <ThreadSidebarChromeProvider apiRef={apiRef}>
          <div />
        </ThreadSidebarChromeProvider>
      </WorkspaceToolsChromeProvider>
    );
  }

  const { unmount } = render(<ParentHost />);

  expect(observed.api).not.toBeNull();
  expect(typeof observed.api?.openSidebar).toBe("function");
  expect(typeof observed.api?.toggle).toBe("function");
  expect(apiRef.current).toBe(observed.api);

  unmount();
  expect(apiRef.current).toBeNull();
});

test("DreamSettingsPanel derives loading=true immediately on initial render and key changes without an empty non-loading flash", async () => {
  let resolveFirst!: (value: Array<{ id: string }>) => void;
  let resolveSecond!: (value: Array<{ id: string }>) => void;
  const onListDreamsOverview = vi
    .fn()
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveFirst = resolve;
        }),
    )
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveSecond = resolve;
        }),
    );

  const settings = {
    dreamEnabled: true,
    dreamDebugMode: false,
  } as SettingsFormState;

  const makeSnapshot = (processedCount: number) =>
    ({
      workspaceRoot: "/workspace/demo",
      git: { branch: "main" },
      dreams: {
        collector: {
          state: "idle",
          pendingCount: 0,
          processedCount,
        },
      },
    }) as unknown as DesktopSnapshot;

  const { rerender } = render(
    <DreamSettingsPanel
      settings={settings}
      snapshot={makeSnapshot(1)}
      onSavePatch={vi.fn()}
      onListDreamsOverview={onListDreamsOverview}
    />,
  );

  await waitFor(() => expect(screen.getByTestId("dream-graph-card")).toBeTruthy());
  expect(dreamCardRenderStates[0]).toEqual({ loading: true, itemsCount: 0 });

  resolveFirst([{ id: "dream-1" }]);
  await waitFor(() =>
    expect(screen.getByTestId("dream-graph-card").getAttribute("data-loading")).toBe("false"),
  );

  const countBeforeSwitch = dreamCardRenderStates.length;
  rerender(
    <DreamSettingsPanel
      settings={settings}
      snapshot={makeSnapshot(2)}
      onSavePatch={vi.fn()}
      onListDreamsOverview={onListDreamsOverview}
    />,
  );

  const statesAfterSwitch = dreamCardRenderStates.slice(countBeforeSwitch);
  expect(statesAfterSwitch.length).toBeGreaterThan(0);
  expect(statesAfterSwitch[0]).toEqual({ loading: true, itemsCount: 0 });

  resolveSecond([{ id: "dream-2" }]);
  await waitFor(() =>
    expect(screen.getByTestId("dream-graph-card").getAttribute("data-loading")).toBe("false"),
  );
});

test("DreamGraphCard follows system appearance changes while mounted", async ({
  onTestFinished,
}) => {
  const { DreamGraphCard } = await vi.importActual<typeof import("@/components/dream-graph-card")>(
    "@/components/dream-graph-card",
  );
  const media = window.matchMedia("(prefers-color-scheme: dark)");
  const matchMedia = vi.spyOn(window, "matchMedia").mockReturnValue(media);
  onTestFinished(() => matchMedia.mockRestore());
  Object.assign(media, { matches: true });

  render(
    <AppearanceProvider>
      <DreamGraphCard items={[]} collectorState="idle" dreamEnabled debugMode={false} />
    </AppearanceProvider>,
  );
  const logo = await screen.findByAltText(product.name);
  expect(logo.getAttribute("src")).toBe(spiritAgentBrandIconSrc(true));

  act(() => {
    Object.assign(media, { matches: false });
    media.dispatchEvent(new Event("change"));
  });
  expect(logo.getAttribute("src")).toBe(spiritAgentBrandIconSrc(false));
});
