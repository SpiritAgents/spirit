/** @vitest-environment jsdom */

import "./setup";

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { AutomationsView } from "@/components/automations-view";
import type { DesktopAutomationListItem, DesktopSnapshot } from "@spiritagent/api/types";
import { UiTestProviders } from "./ui-test-providers";

beforeEach(() => {
  if (typeof globalThis.ResizeObserver === "undefined") {
    globalThis.ResizeObserver = class ResizeObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
});

afterEach(() => {
  cleanup();
});

function makeAutomation(id: string, title: string): DesktopAutomationListItem {
  return {
    id,
    title,
    enabled: true,
    scheduleLabel: "Daily at 09:00",
    trigger: {
      kind: "time",
      schedule: { kind: "daily", hour: 9, minute: 0 },
    },
    updatedAtUnixMs: 1_700_000_000_000,
  };
}

function makeSnapshot(items: DesktopAutomationListItem[]): DesktopSnapshot {
  return {
    automationsList: items,
  } as unknown as DesktopSnapshot;
}

describe("AutomationsView", () => {
  test("wraps long automation lists in a ScrollArea", () => {
    const items = Array.from({ length: 20 }, (_, index) =>
      makeAutomation(`auto-${index}`, `Automation ${index + 1}`),
    );
    const { container } = render(
      <UiTestProviders>
        <AutomationsView
          snapshot={makeSnapshot(items)}
          apiReady
          busyAction=""
          onCreateAutomation={vi.fn()}
          onGenerateAutomation={vi.fn()}
          onOpenAutomation={vi.fn()}
          onDeleteAutomation={vi.fn()}
        />
      </UiTestProviders>,
    );

    const scrollViewport = container.querySelector('[data-slot="scroll-area-viewport"]');
    expect(scrollViewport).not.toBeNull();
    expect(scrollViewport?.textContent).toContain("Automation 1");
    expect(scrollViewport?.textContent).toContain("Automation 20");
  });

  test("keeps automation rows free of inline delete buttons and opens delete via context menu", async () => {
    const items = [makeAutomation("auto-1", "Nightly Sync"), makeAutomation("auto-2", "PR Triage")];
    render(
      <UiTestProviders>
        <AutomationsView
          snapshot={makeSnapshot(items)}
          apiReady
          busyAction=""
          onCreateAutomation={vi.fn()}
          onGenerateAutomation={vi.fn()}
          onOpenAutomation={vi.fn()}
          onDeleteAutomation={vi.fn()}
        />
      </UiTestProviders>,
    );

    expect(screen.queryByRole("button", { name: /Delete automation/i })).toBeNull();

    const firstRowButton = screen.getByRole("button", { name: /^Nightly Sync/i });
    fireEvent.contextMenu(firstRowButton);
    const deleteMenuItem = await screen.findByRole("menuitem", { name: /Delete automation/i });
    fireEvent.click(deleteMenuItem);

    expect(await screen.findByRole("alertdialog")).toBeTruthy();
  });

  test("catches deletion errors, keeps confirmation dialog open, and closes on retry success", async () => {
    const items = [makeAutomation("auto-1", "Nightly Sync")];
    const onDeleteAutomation = vi
      .fn<(id: string) => Promise<void>>()
      .mockRejectedValueOnce(new Error("Permission denied"))
      .mockResolvedValueOnce(undefined);

    render(
      <UiTestProviders>
        <AutomationsView
          snapshot={makeSnapshot(items)}
          apiReady
          busyAction=""
          onCreateAutomation={vi.fn()}
          onGenerateAutomation={vi.fn()}
          onOpenAutomation={vi.fn()}
          onDeleteAutomation={onDeleteAutomation}
        />
      </UiTestProviders>,
    );

    fireEvent.contextMenu(screen.getByRole("button", { name: /^Nightly Sync/i }));
    fireEvent.click(await screen.findByRole("menuitem", { name: /Delete automation/i }));
    const dialog = await screen.findByRole("alertdialog");

    await act(async () => {
      fireEvent.click(within(dialog).getByRole("button", { name: /^Delete$/i }));
      await Promise.resolve();
    });

    expect(onDeleteAutomation).toHaveBeenCalledTimes(1);
    expect(onDeleteAutomation).toHaveBeenCalledWith("auto-1");
    expect(screen.getByRole("alertdialog")).toBeTruthy();
    expect(within(screen.getByRole("alertdialog")).getByRole("alert").textContent).toContain(
      "Permission denied",
    );

    await act(async () => {
      fireEvent.click(
        within(screen.getByRole("alertdialog")).getByRole("button", { name: /^Delete$/i }),
      );
      await Promise.resolve();
    });

    expect(onDeleteAutomation).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });
});
