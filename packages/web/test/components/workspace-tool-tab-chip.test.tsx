/** @vitest-environment jsdom */

import "./setup";

import { fireEvent, render } from "@testing-library/react";
import { FileText } from "lucide-react";
import { describe, expect, test, vi } from "vitest";

import { WorkspaceToolTabChip } from "@/components/workspace-tool-tab-chip";

describe("WorkspaceToolTabChip", () => {
  test("selecting a tab and closing it remain separate actions", () => {
    const onSelect = vi.fn();
    const onClose = vi.fn();
    const { getByRole } = render(
      <WorkspaceToolTabChip
        tab={{ id: "file-tab", kind: "built-in", builtInKind: "files", tabTitle: "notes.md" }}
        icon={FileText}
        label="Files"
        selected={false}
        onSelect={onSelect}
        onClose={onClose}
      />,
    );
    const tab = getByRole("tab", { name: "notes.md" });
    expect(tab.getAttribute("aria-selected")).toBe("false");
    expect(tab.getAttribute("aria-controls")).toBe("workspace-tool-panel-file-tab");
    fireEvent.click(tab);
    expect(onSelect).toHaveBeenCalledExactlyOnceWith("file-tab");

    onSelect.mockClear();
    const close = getByRole("button", { name: "Close Files tab" });
    expect(tab.contains(close)).toBe(false);
    fireEvent.click(close);
    expect(onClose).toHaveBeenCalledExactlyOnceWith("file-tab");
    expect(onSelect).not.toHaveBeenCalled();
  });

  test("untitled built-in tabs still show their default label and close button", () => {
    const onSelect = vi.fn();
    const onClose = vi.fn();
    const { getByRole } = render(
      <WorkspaceToolTabChip
        tab={{ id: "empty-files", kind: "built-in", builtInKind: "files" }}
        icon={FileText}
        label="Files"
        selected
        onSelect={onSelect}
        onClose={onClose}
      />,
    );
    const tab = getByRole("tab", { name: "Files" });
    const chip = tab.closest("[data-slot='workspace-tool-tab-chip']");
    expect(tab.getAttribute("aria-selected")).toBe("true");
    expect(tab.tabIndex).toBe(0);
    expect(tab.querySelector("[data-slot='workspace-tool-tab-title']")?.textContent).toBe("Files");
    expect(chip?.className.split(/\s+/)).not.toContain("size-7");
    expect(chip?.className.split(/\s+/)).toContain("h-7");

    fireEvent.click(tab);
    expect(onSelect).toHaveBeenCalledExactlyOnceWith("empty-files");

    const close = getByRole("button", { name: "Close Files tab" });
    fireEvent.click(close);
    expect(onClose).toHaveBeenCalledExactlyOnceWith("empty-files");
  });

  test("tabs share the chrome height and rounded tab button radius", () => {
    const { getByRole } = render(
      <WorkspaceToolTabChip
        tab={{ id: "file-tab", kind: "built-in", builtInKind: "files", tabTitle: "notes.md" }}
        icon={FileText}
        label="Files"
        selected={false}
        onSelect={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    const tab = getByRole("tab", { name: "notes.md" });
    expect(tab.className).toContain("rounded-lg");
    expect(tab.className).not.toContain("rounded-[inherit]");
    const titledChip = tab.closest("[data-slot='workspace-tool-tab-chip']");
    const titledClasses = titledChip?.className.split(/\s+/) ?? [];
    expect(titledClasses).toEqual(expect.arrayContaining(["h-7"]));
    expect(titledClasses).not.toContain("h-8");
  });

  test("titled tabs fade their titles for both hover and keyboard focus", () => {
    const { getByRole } = render(
      <WorkspaceToolTabChip
        tab={{ id: "file-tab", kind: "built-in", builtInKind: "files", tabTitle: "notes.md" }}
        icon={FileText}
        label="Files"
        selected={false}
        onSelect={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    const title = getByRole("tab", { name: "notes.md" }).querySelector(
      "[data-slot='workspace-tool-tab-title']",
    );
    expect(title?.className).toContain("group-hover/tab:workspace-tab-title-fade");
    expect(title?.className).toContain("group-focus-within/tab:workspace-tab-title-fade");
  });

  test("the close action is a compact circle rather than a rectangular tab overlay", () => {
    const { getByRole } = render(
      <WorkspaceToolTabChip
        tab={{ id: "file-tab", kind: "built-in", builtInKind: "files", tabTitle: "notes.md" }}
        icon={FileText}
        label="Files"
        selected={false}
        onSelect={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    const closeClasses = getByRole("button", { name: "Close Files tab" }).className.split(/\s+/);
    expect(closeClasses).toEqual(
      expect.arrayContaining(["size-5", "rounded-full", "right-1", "top-1/2"]),
    );
    expect(closeClasses).not.toEqual(expect.arrayContaining(["inset-y-0", "w-8", "rounded-r-lg"]));
  });
});

test("extension chips render their shared icon node without an image-only path", () => {
  const { container } = render(
    <WorkspaceToolTabChip
      tab={{
        id: "extension-tab",
        kind: "extension",
        extensionId: "personal/demo",
        contributionId: "notes",
        instanceId: "instance",
        channelId: "channel",
        scope: { kind: "window-shared" },
        tabTitle: "Notes",
      }}
      icon={FileText}
      iconNode={
        <span
          data-testid="extension-icon"
          style={{ backgroundColor: "currentColor", maskImage: "url(icons/notes.svg)" }}
        />
      }
      label="Notes"
      selected
      onSelect={() => {}}
      onClose={() => {}}
    />,
  );
  expect(container.querySelector('[data-testid="extension-icon"]')).toBeTruthy();
  expect(container.querySelector("img")).toBeNull();
});
