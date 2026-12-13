/** @vitest-environment jsdom */

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { DetailPageTabs } from "./detail-page-tabs.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement | null = null;
let root: Root | null = null;

afterEach(() => {
  if (root) {
    act(() => {
      root?.unmount();
    });
    root = null;
  }
  container?.remove();
  container = null;
});

function renderTabs(element: React.ReactElement) {
  if (!container) {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  }
  act(() => {
    root?.render(element);
  });
}

const SAMPLE_TABS = [
  { id: "overview", label: "Overview" },
  { id: "files", label: "Files" },
  { id: "commits", label: "Commits" },
] as const;

describe("DetailPageTabs", () => {
  it("scopes tab and tabpanel IDs per instance and applies focus-visible styling to tabs", () => {
    renderTabs(
      <>
        <DetailPageTabs
          tabs={SAMPLE_TABS}
          activeTab="overview"
          onTabChange={() => {}}
          ariaLabel="First detail tabs"
        >
          <div>First panel</div>
        </DetailPageTabs>
        <DetailPageTabs
          tabs={SAMPLE_TABS}
          activeTab="overview"
          onTabChange={() => {}}
          ariaLabel="Second detail tabs"
        >
          <div>Second panel</div>
        </DetailPageTabs>
      </>,
    );

    const tabs = Array.from(container?.querySelectorAll<HTMLButtonElement>('[role="tab"]') ?? []);
    const panels = Array.from(container?.querySelectorAll<HTMLElement>('[role="tabpanel"]') ?? []);
    expect(tabs).toHaveLength(6);
    expect(panels).toHaveLength(2);

    const allIds = [...tabs.map((tab) => tab.id), ...panels.map((panel) => panel.id)];
    expect(new Set(allIds).size).toBe(allIds.length);

    expect(panels[0]?.getAttribute("aria-labelledby")).toBe(tabs[0]?.id);
    expect(tabs[0]?.getAttribute("aria-controls")).toBe(panels[0]?.id);
    expect(panels[1]?.getAttribute("aria-labelledby")).toBe(tabs[3]?.id);
    expect(tabs[3]?.getAttribute("aria-controls")).toBe(panels[1]?.id);

    for (const tab of tabs) {
      const tokens = tab.className.split(/\s+/);
      expect(tokens).toContain("outline-none");
      expect(tokens).toContain("focus-visible:ring-2");
      expect(tokens).toContain("focus-visible:ring-ring/50");
    }
  });

  it("keeps manual arrow roving focus and resyncs the roving tab stop when activeTab changes programmatically", async () => {
    const onTabChange = vi.fn();
    renderTabs(
      <DetailPageTabs
        tabs={SAMPLE_TABS}
        activeTab="overview"
        onTabChange={onTabChange}
        ariaLabel="Detail tabs"
      >
        <div>Overview panel</div>
      </DetailPageTabs>,
    );

    const getTabs = () =>
      Array.from(container?.querySelectorAll<HTMLButtonElement>('[role="tab"]') ?? []);

    expect(getTabs().map((tab) => tab.tabIndex)).toEqual([0, -1, -1]);

    // ArrowRight moves roving focus to Files without calling onTabChange.
    act(() => {
      getTabs()[0]?.focus();
      getTabs()[0]?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }),
      );
    });
    await act(async () => {
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 0);
      });
    });
    expect(onTabChange).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(getTabs()[1]);
    expect(getTabs().map((tab) => tab.tabIndex)).toEqual([-1, 0, -1]);

    // Programmatic activeTab change to Commits immediately resyncs the roving tab stop.
    renderTabs(
      <DetailPageTabs
        tabs={SAMPLE_TABS}
        activeTab="commits"
        onTabChange={onTabChange}
        ariaLabel="Detail tabs"
      >
        <div>Commits panel</div>
      </DetailPageTabs>,
    );
    expect(getTabs().map((tab) => tab.tabIndex)).toEqual([-1, -1, 0]);
  });
});
