/** @vitest-environment jsdom */

import "./setup";

import { act, render, screen, within } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import i18n from "@/lib/i18n";

import { MarketplaceContributionGroups } from "@/components/marketplace-contribution-groups";

afterEach(async () => {
  await act(async () => {
    await i18n.changeLanguage("en-US");
  });
});

test("renders declaring extension's Contribution Points section with icon, title, and overview without mode badges", async () => {
  const { container } = render(
    <MarketplaceContributionGroups
      item={{
        id: "built-in/workflow-core",
        registeredContributionPoints: [
          {
            id: "workflow.triggers",
            mode: "list",
            displayName: "Workflow Triggers",
            description: "Registers custom workflow triggers.",
            icon: {
              type: "image",
              dataUrl: "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=",
            },
          },
          {
            id: "workflow.status-badge",
            mode: "declarative",
            displayName: "Status Badge",
          },
        ],
      }}
    />,
  );

  const sectionHeading = screen.getByText("Contribution Points");
  const section = sectionHeading.closest("section")!;
  expect(section).not.toBeNull();
  expect(within(section).getByText("Workflow Triggers")).not.toBeNull();
  expect(within(section).getByText("Registers custom workflow triggers.")).not.toBeNull();
  expect(within(section).getByText("Status Badge")).not.toBeNull();
  expect(section.textContent).not.toMatch(/\blist\b|\bdeclarative\b/i);

  // Pre-inlined image icon renders <img>; missing icon falls back to Lucide Puzzle with stroke-width="1.75"
  expect(section.querySelector("img")?.getAttribute("src")).toBe(
    "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=",
  );
  const fallbackSvg = container.querySelector("svg.lucide-puzzle");
  expect(fallbackSvg).not.toBeNull();
  expect(fallbackSvg?.getAttribute("stroke-width")).toBe("1.75");

  // Chinese locale uses "扩展点"
  await act(async () => {
    await i18n.changeLanguage("zh-Hans-CN");
  });
  expect(screen.getByText("扩展点")).not.toBeNull();
});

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

  // Both declarative points from the same owner are grouped into a single section titled by owner's displayName.
  const headings = screen.getAllByText("Workflow Core");
  expect(headings).toHaveLength(1);
  const section = headings[0]!.closest("section")!;
  expect(within(section).getByText("Status Badge")).not.toBeNull();
  expect(within(section).getByText("Displays status in the header.")).not.toBeNull();
  expect(within(section).getByText("Sidebar Panel")).not.toBeNull();
});

test("renders contributing extension's list contributions titled by point displayName with entry metadata and icon fallback", () => {
  render(
    <MarketplaceContributionGroups
      item={{
        id: "built-in/workflow-plugin",
        customContributions: [
          {
            pointId: "workflow.triggers",
            mode: "list",
            ownerExtensionId: "built-in/workflow-core",
            ownerExtensionDisplayName: "Workflow Core",
            pointDisplayName: "Workflow Triggers",
            pointIcon: {
              type: "image",
              dataUrl: "data:image/svg+xml;base64,UE9JTlQ=",
            },
            items: [
              {
                displayName: "Daily Digest",
                description: "Runs every morning.",
                icon: {
                  type: "image",
                  dataUrl: "data:image/svg+xml;base64,SVRFTQ==",
                },
              },
              {
                displayName: "Manual Run",
                description: "Triggered on demand.",
              },
            ],
          },
        ],
      }}
    />,
  );

  const section = screen.getByText("Workflow Triggers").closest("section")!;
  expect(within(section).getByText("Daily Digest")).not.toBeNull();
  expect(within(section).getByText("Runs every morning.")).not.toBeNull();
  expect(within(section).getByText("Manual Run")).not.toBeNull();
  expect(within(section).getByText("Triggered on demand.")).not.toBeNull();

  // First item uses its own icon; second falls back to the point's icon.
  const imgs = Array.from(section.querySelectorAll("img"));
  expect(imgs.map((img) => img.getAttribute("src"))).toEqual([
    "data:image/svg+xml;base64,SVRFTQ==",
    "data:image/svg+xml;base64,UE9JTlQ=",
  ]);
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
  expect(within(listSection).getByText("Works even before the owner is installed.")).not.toBeNull();

  const declSection = screen.getByText("uninstalled.flag").closest("section")!;
  expect(within(declSection).getByText("Declared in the Marketplace Index")).not.toBeNull();
});

test("omits unowned empty list custom contributions instead of rendering a placeholder row", () => {
  const { container } = render(
    <MarketplaceContributionGroups
      item={{
        id: "built-in/workflow-plugin",
        customContributions: [
          {
            pointId: "uninstalled.empty",
            mode: "list",
            items: [],
          },
        ],
      }}
    />,
  );

  expect(container.firstChild).toBeNull();
});
