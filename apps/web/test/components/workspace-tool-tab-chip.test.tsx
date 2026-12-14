/** @vitest-environment jsdom */

import "./setup";

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { File } from "lucide-react";
import { afterEach, describe, expect, it, vi } from "vitest";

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

afterEach(() => {
  cleanup();
});

describe("WorkspaceToolTabChip", () => {
  it("uses displayTitle for the close button aria-label and keeps selected tab close control visible on touch/coarse pointers", () => {
    const onSelect = vi.fn();
    const onClose = vi.fn();
    const tab = createTab();

    const { rerender } = render(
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

    const tabButton = screen.getByRole("tab");
    expect(tabButton.getAttribute("title")).toBe("ACCESSIBILITY.md");

    const closeButton = screen.getByRole("button", { name: "Close ACCESSIBILITY.md tab" });
    expect(closeButton.className).toContain("[@media(hover:none)]:opacity-100");
    expect(closeButton.className).toContain("[@media(hover:none)]:pointer-events-auto");
    expect(closeButton.className).toContain("pointer-coarse:opacity-100");
    expect(closeButton.className).toContain("pointer-coarse:pointer-events-auto");

    const titleSpan = document.querySelector<HTMLElement>(
      '[data-slot="workspace-tool-tab-title"]',
    )!;
    expect(titleSpan.className).toContain("[@media(hover:none)]:workspace-tab-title-fade");
    expect(titleSpan.className).toContain("pointer-coarse:workspace-tab-title-fade");

    // Clicking the close button closes without selecting.
    fireEvent.click(closeButton);
    expect(onClose).toHaveBeenCalledWith("tab-files-1");
    expect(onSelect).not.toHaveBeenCalled();

    // Unselected tab omits the idle coarse-pointer visibility overrides and falls back to label when tabTitle is empty.
    rerender(
      <UiTestProviders>
        <RovingFocusGroup orientation="horizontal">
          <WorkspaceToolTabChip
            tab={createTab({ tabTitle: "   " })}
            icon={File}
            label="Files"
            selected={false}
            onSelect={onSelect}
            onClose={onClose}
          />
        </RovingFocusGroup>
      </UiTestProviders>,
    );

    const fallbackCloseButton = screen.getByRole("button", { name: "Close Files tab" });
    expect(fallbackCloseButton.className).not.toContain("[@media(hover:none)]:opacity-100");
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

    // Right-click auxclick (button 2) must not close.
    fireEvent(
      tabButton,
      new MouseEvent("auxclick", { bubbles: true, cancelable: true, button: 2 }),
    );
    expect(onClose).not.toHaveBeenCalled();

    // Middle-click auxclick (button 1) closes the tab.
    fireEvent(
      tabButton,
      new MouseEvent("auxclick", { bubbles: true, cancelable: true, button: 1 }),
    );
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledWith("tab-files-1");
    expect(onSelect).not.toHaveBeenCalled();
  });
});
