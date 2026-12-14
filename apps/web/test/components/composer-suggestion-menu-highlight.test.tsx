/** @vitest-environment jsdom */

import "./setup";

import { useState } from "react";
import { fireEvent, render } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";

import { DropdownMenu, DropdownMenuContent } from "@spiritagent/ui/dropdown-menu";
import { SkillSlashMenu } from "@/components/skill-slash-menu";
import { WorkspaceFileReferenceMenu } from "@/components/workspace-file-reference-menu";
import { DESKTOP_OVERLAY_LIST_ITEM_SELECTED } from "@/lib/desktop-chrome";
import i18n from "@/lib/i18n";
import type { AtReferenceMenuItem } from "@/lib/composer-at-reference-demo";
import type { SkillSlashSuggestion } from "@spiritagent/ui/composer";

beforeEach(async () => {
  await i18n.changeLanguage("en-US");
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

const SLASH_ITEMS: SkillSlashSuggestion[] = [
  {
    id: "export",
    name: "export-session",
    alias: "export-session",
    kind: "export-session",
    description: "Export session",
  },
  {
    id: "compact",
    name: "compact",
    alias: "compact",
    kind: "compact",
    description: "Compact history",
  },
  {
    id: "fork",
    name: "fork",
    alias: "fork",
    kind: "fork",
    description: "Fork session",
  },
];

const AT_ITEMS: AtReferenceMenuItem[] = [
  { kind: "file", path: "src/alpha.ts" },
  { kind: "file", path: "src/beta.ts" },
  { kind: "file", path: "src/gamma.ts" },
];

const SELECTED_CLASS = DESKTOP_OVERLAY_LIST_ITEM_SELECTED.split(/\s+/u)[0]!;

test("SkillSlashMenu updates selectedIndex on pointer hover so keyboard commit uses hovered item", () => {
  const onSelectedChange = vi.fn();
  function Harness() {
    const [selectedIndex, setSelectedIndex] = useState(0);
    return (
      <DropdownMenu open modal={false}>
        <DropdownMenuContent>
          <SkillSlashMenu
            suggestions={SLASH_ITEMS}
            selectedIndex={selectedIndex}
            onSelectedIndexChange={(index) => {
              onSelectedChange(index);
              setSelectedIndex(index);
            }}
            onApplySuggestion={() => {}}
          />
        </DropdownMenuContent>
      </DropdownMenu>
    );
  }

  render(<Harness />);
  const items = document.body.querySelectorAll<HTMLElement>("[data-skill-slash-index]");
  expect(items).toHaveLength(3);
  expect(items[0]?.classList.contains(SELECTED_CLASS)).toBe(true);

  fireEvent.mouseEnter(items[2]!);
  expect(onSelectedChange).toHaveBeenCalledWith(2);
  expect(items[2]?.classList.contains(SELECTED_CLASS)).toBe(true);
  expect(items[0]?.classList.contains(SELECTED_CLASS)).toBe(false);

  fireEvent.mouseLeave(items[2]!.parentElement!);
  expect(items[2]?.classList.contains(SELECTED_CLASS)).toBe(false);
});

test("WorkspaceFileReferenceMenu updates selectedIndex on pointer hover", () => {
  const onSelectedChange = vi.fn();
  function Harness() {
    const [selectedIndex, setSelectedIndex] = useState(0);
    return (
      <DropdownMenu open modal={false}>
        <DropdownMenuContent>
          <WorkspaceFileReferenceMenu
            items={AT_ITEMS}
            selectedIndex={selectedIndex}
            onSelectedIndexChange={(index) => {
              onSelectedChange(index);
              setSelectedIndex(index);
            }}
            onApplyFile={() => {}}
            onApplySession={() => {}}
            onOpenSessions={() => {}}
            onBack={() => {}}
          />
        </DropdownMenuContent>
      </DropdownMenu>
    );
  }

  render(<Harness />);
  const items = document.body.querySelectorAll<HTMLElement>(
    "[data-workspace-file-reference-index]",
  );
  expect(items).toHaveLength(3);

  fireEvent.mouseEnter(items[1]!);
  expect(onSelectedChange).toHaveBeenCalledWith(1);
  expect(items[1]?.classList.contains(SELECTED_CLASS)).toBe(true);
  expect(items[0]?.classList.contains(SELECTED_CLASS)).toBe(false);
});
