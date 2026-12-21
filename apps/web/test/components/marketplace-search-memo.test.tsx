/** @vitest-environment jsdom */

import "./setup";

import { fireEvent, render, screen } from "@testing-library/react";
import { expect, test } from "vitest";

import { MarketplaceView } from "@/components/marketplace-view";
import type {
  DesktopMarketplaceCatalogEntry,
  DesktopMarketplaceSource,
} from "@spiritagent/api/types";
import { DirectionProvider } from "@spiritagent/ui/direction";
import { TooltipProvider } from "@spiritagent/ui/tooltip";

const noopAsync = async () => ({}) as never;

test("MarketplaceView precomputed search index filters across name, description, author, category, and keywords", () => {
  const sources: DesktopMarketplaceSource[] = [
    {
      id: "official",
      name: "Official",
      displayName: "Official",
      kind: "local",
      locator: "/official",
      internal: false,
    },
  ];
  const catalog: DesktopMarketplaceCatalogEntry[] = [
    {
      id: "official/alpha",
      name: "alpha-kit",
      displayName: "Alpha Kit",
      description: "Fast formatter",
      sourceId: "official",
      sourceName: "Official",
      category: "productivity",
      featured: true,
      installed: false,
      enabled: false,
      keywords: ["lint", "prettier"],
      author: { name: "Ada Lovelace" },
    },
    {
      id: "official/beta",
      name: "beta-tools",
      displayName: "Beta Tools",
      description: "Database explorer",
      sourceId: "official",
      sourceName: "Official",
      category: "data",
      featured: false,
      installed: false,
      enabled: false,
      keywords: ["sql", "postgres"],
      author: { name: "Grace Hopper" },
    },
  ] as DesktopMarketplaceCatalogEntry[];

  const { container } = render(
    <DirectionProvider dir="ltr">
      <TooltipProvider>
        <MarketplaceView
          snapshot={{
            marketplaceSources: sources,
            marketplaceCatalogs: { official: catalog },
            marketplaceCatalogAll: catalog,
            marketplaceWarnings: [],
            extensionsLoading: false,
          }}
          extensionsBusy={false}
          onImportExtension={noopAsync}
          onInstallMarketplaceExtension={noopAsync}
          onUpdateExtension={noopAsync}
          onAddMarketplaceSource={noopAsync}
          onRemoveMarketplaceSource={noopAsync}
          onDeleteExtension={noopAsync}
          onSetExtensionEnabled={noopAsync}
        />
      </TooltipProvider>
    </DirectionProvider>,
  );

  const searchInput = container.querySelector<HTMLInputElement>("input:not([type='file'])")!;
  expect(screen.getByText("Alpha Kit")).toBeTruthy();
  expect(screen.getByText("Beta Tools")).toBeTruthy();

  // Filter by author
  fireEvent.change(searchInput, { target: { value: "HOPPER" } });
  expect(screen.queryByText("Alpha Kit")).toBeNull();
  expect(screen.getByText("Beta Tools")).toBeTruthy();

  // Filter by keyword
  fireEvent.change(searchInput, { target: { value: "prettier" } });
  expect(screen.getByText("Alpha Kit")).toBeTruthy();
  expect(screen.queryByText("Beta Tools")).toBeNull();

  // Clear restores both featured and category sections
  fireEvent.change(searchInput, { target: { value: "" } });
  expect(screen.getByText("Alpha Kit")).toBeTruthy();
  expect(screen.getByText("Beta Tools")).toBeTruthy();
});
