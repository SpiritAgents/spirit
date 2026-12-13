/** @vitest-environment jsdom */

import "./setup";

import { fireEvent, render, screen } from "@testing-library/react";
import { expect, test } from "vitest";

import {
  ComposerRewindWarningsBanner,
  type RewindWarningItem,
} from "@/components/composer-rewind-warnings-banner";

const warnings: RewindWarningItem[] = [
  { path: "src/a.ts", action: "edit_file", message: "Modified externally since checkpoint" },
  { path: "src/b.ts", action: "create_file", message: "Permission denied reverting file" },
  { path: "src/c.ts", action: "delete_file", message: "Deleted outside session" },
];

test("renders all rewind warnings with status role, full path+message tooltips, and dismisses cleanly", () => {
  const { rerender } = render(
    <ComposerRewindWarningsBanner warnings={warnings} sessionKey="session-1" />,
  );

  const banner = screen.getByRole("status");
  expect(banner.textContent).toContain("Rewind complete. 3 file changes need attention.");

  const items = screen.getAllByRole("listitem");
  expect(items).toHaveLength(3);
  for (let index = 0; index < warnings.length; index += 1) {
    const expected = `${warnings[index]!.path}: ${warnings[index]!.message}`;
    expect(items[index]!.textContent).toBe(expected);
    expect(items[index]!.getAttribute("title")).toBe(expected);
  }

  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  expect(screen.queryByRole("status")).toBeNull();

  // Reappears when a new warning batch arrives.
  rerender(
    <ComposerRewindWarningsBanner
      warnings={[{ path: "src/d.ts", action: "edit_file", message: "Conflict restoring file" }]}
      sessionKey="session-1"
    />,
  );
  expect(screen.getByRole("status").textContent).toContain("src/d.ts: Conflict restoring file");
});

test("reappears when switching sessions or when warnings clear and reoccur", () => {
  const { rerender } = render(
    <ComposerRewindWarningsBanner warnings={[warnings[0]!]} sessionKey="session-1" />,
  );

  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  expect(screen.queryByRole("status")).toBeNull();

  rerender(<ComposerRewindWarningsBanner warnings={[warnings[0]!]} sessionKey="session-2" />);
  expect(screen.getByRole("status")).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  expect(screen.queryByRole("status")).toBeNull();

  rerender(<ComposerRewindWarningsBanner warnings={[]} sessionKey="session-2" />);
  rerender(<ComposerRewindWarningsBanner warnings={[warnings[0]!]} sessionKey="session-2" />);
  expect(screen.getByRole("status")).toBeTruthy();
});
