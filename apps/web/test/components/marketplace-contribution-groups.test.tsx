/** @vitest-environment jsdom */

import "./setup";

import { render, screen, within } from "@testing-library/react";
import { expect, test } from "vitest";

import { MarketplaceContributionGroups } from "@/components/marketplace-contribution-groups";

test("renders contributing extension's declarative contributions grouped under owner displayName", () => {
  render(
    <MarketplaceContributionGroups
      item={{
        id: "built-in/workflow-plugin",
        customContributions: [
          {
            pointId: "workflow.status-badge",
            mode: "declarative",
            ownerExtensionId: "built-in/workflow-core",
            ownerExtensionDisplayName: "Workflow Core",
            pointDisplayName: "Status Badge",
            pointDescription: "Displays status in the header.",
            pointIcon: { type: "spirit", name: "globe" },
          },
          {
            pointId: "workflow.sidebar-panel",
            mode: "declarative",
            ownerExtensionId: "built-in/workflow-core",
            ownerExtensionDisplayName: "Workflow Core",
            pointDisplayName: "Sidebar Panel",
          },
        ],
      }}
    />,
  );

  const headings = screen.getAllByText("Workflow Core");
  expect(headings).toHaveLength(1);
  const section = headings[0]!.closest("section")!;
  expect(within(section).getByText("Status Badge")).not.toBeNull();
  expect(within(section).getByText("Sidebar Panel")).not.toBeNull();
});

test("renders custom contributions gracefully when declaring extension is not installed", () => {
  render(
    <MarketplaceContributionGroups
      item={{
        id: "built-in/workflow-plugin",
        customContributions: [
          {
            pointId: "uninstalled.triggers",
            mode: "list",
            items: [
              {
                displayName: "Orphan Trigger",
                description: "Works even before the owner is installed.",
              },
            ],
          },
          {
            pointId: "uninstalled.flag",
            mode: "declarative",
          },
        ],
      }}
    />,
  );

  const listSection = screen.getByText("uninstalled.triggers").closest("section")!;
  expect(within(listSection).getByText("Orphan Trigger")).not.toBeNull();

  expect(screen.getByText("uninstalled.flag")).toBeTruthy();
});
