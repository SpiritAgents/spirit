/** @vitest-environment jsdom */

import "./setup";

import { fireEvent, render, screen } from "@testing-library/react";
import { File } from "lucide-react";
import { describe, expect, it, vi } from "vitest";

import { WorkspaceToolTabChip } from "@/components/workspace-tool-tab-chip";
import { RovingFocusGroup } from "@spiritagent/ui/roving-focus-group";
import type { WorkspaceToolTab } from "@/lib/workspace-tool-tabs";
import { UiTestProviders } from "./ui-test-providers";

function createTab(overrides: Partial<WorkspaceToolTab> = {}): WorkspaceToolTab {
  return {
    id: "tab-files-1",
    kind: "files",
    tabTitle: "ACCESSIBILITY.md",
    ...overrides,
  } as WorkspaceToolTab;
}

describe("WorkspaceToolTabChip", () => {
  it("closes the named tab without selecting it", () => {
    const onSelect = vi.fn();
    const onClose = vi.fn();
    const tab = createTab();

    render(
      <UiTestProviders>
        <RovingFocusGroup orientation="horizontal">
          <WorkspaceToolTabChip
            tab={tab}
            icon={File}
            label="Files"
            selected
            onSelect={onSelect}
            onClose={onClose}
          />
        </RovingFocusGroup>
      </UiTestProviders>,
    );

    const closeButton = screen.getByRole("button", { name: "Close ACCESSIBILITY.md tab" });
    fireEvent.click(closeButton);
    expect(onClose).toHaveBeenCalledWith("tab-files-1");
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("closes the tab on middle-click (auxclick button 1) and ignores other auxiliary buttons", () => {
    const onSelect = vi.fn();
    const onClose = vi.fn();

    render(
      <UiTestProviders>
        <RovingFocusGroup orientation="horizontal">
          <WorkspaceToolTabChip
            tab={createTab()}
            icon={File}
            label="Files"
            selected
            onSelect={onSelect}
            onClose={onClose}
          />
        </RovingFocusGroup>
      </UiTestProviders>,
    );

    const tabButton = screen.getByRole("tab");

    const middleDown = new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 1 });
    fireEvent(tabButton, middleDown);
    expect(middleDown.defaultPrevented).toBe(true);

    fireEvent(
      tabButton,
      new MouseEvent("auxclick", { bubbles: true, cancelable: true, button: 2 }),
    );
    expect(onClose).not.toHaveBeenCalled();

    fireEvent(
      tabButton,
      new MouseEvent("auxclick", { bubbles: true, cancelable: true, button: 1 }),
    );
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledWith("tab-files-1");
    expect(onSelect).not.toHaveBeenCalled();
  });
});
