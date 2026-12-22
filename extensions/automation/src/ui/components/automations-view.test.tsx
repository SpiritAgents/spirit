/** @vitest-environment jsdom */

import "../../test-fixtures/setup.js";

import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, test, vi } from "vitest";

import { AutomationsView } from "./automations-view.js";
import type { AutomationListItem } from "@spiritagent/automations";
import { UiTestProviders } from "../../test-fixtures/ui-test-providers.js";

function makeAutomation(id: string, title: string): AutomationListItem {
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

describe("AutomationsView", () => {
  test("catches deletion errors, keeps confirmation dialog open, and closes on retry success", async () => {
    const items = [makeAutomation("auto-1", "Nightly Sync")];
    const releaseModal = vi.fn();
    const onDeleteAutomation = vi
      .fn<(id: string) => Promise<void>>()
      .mockRejectedValueOnce(new Error("Permission denied"))
      .mockResolvedValueOnce(undefined);

    render(
      <UiTestProviders>
        <AutomationsView
          items={items}
          openModal={(setOpen) => setOpen(true)}
          releaseModal={releaseModal}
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
    expect(releaseModal).not.toHaveBeenCalled();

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
    await waitFor(() => expect(releaseModal).toHaveBeenCalledOnce());
  });
});
