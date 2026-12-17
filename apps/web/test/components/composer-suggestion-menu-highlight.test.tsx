/** @vitest-environment jsdom */

import "./setup";

import { fireEvent, render } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";

import { DropdownMenu, DropdownMenuContent } from "@spiritagent/ui/dropdown-menu";
import { SkillSlashMenu } from "@/components/skill-slash-menu";
import { WorkspaceFileReferenceMenu } from "@/components/workspace-file-reference-menu";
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

test("SkillSlashMenu updates selectedIndex on pointer hover", () => {
  const onSelectedChange = vi.fn();
  render(
    <DropdownMenu open modal={false}>
      <DropdownMenuContent>
        <SkillSlashMenu
          suggestions={SLASH_ITEMS}
          selectedIndex={0}
          onSelectedIndexChange={onSelectedChange}
          onApplySuggestion={() => {}}
        />
      </DropdownMenuContent>
    </DropdownMenu>,
  );
  const items = document.body.querySelectorAll<HTMLElement>("[data-skill-slash-index]");

  fireEvent.mouseEnter(items[2]!);
  expect(onSelectedChange).toHaveBeenCalledWith(2);
});

test("WorkspaceFileReferenceMenu updates selectedIndex on pointer hover", () => {
  const onSelectedChange = vi.fn();
  render(
    <DropdownMenu open modal={false}>
      <DropdownMenuContent>
        <WorkspaceFileReferenceMenu
          items={AT_ITEMS}
          selectedIndex={0}
          onSelectedIndexChange={onSelectedChange}
          onApplyFile={() => {}}
          onApplySession={() => {}}
          onOpenSessions={() => {}}
          onBack={() => {}}
        />
      </DropdownMenuContent>
    </DropdownMenu>,
  );
  const items = document.body.querySelectorAll<HTMLElement>(
    "[data-workspace-file-reference-index]",
  );

  fireEvent.mouseEnter(items[1]!);
  expect(onSelectedChange).toHaveBeenCalledWith(1);
});
