/** @vitest-environment jsdom */

import "./setup";

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";

import { MarketplaceInstalledExtensionActions } from "@/components/marketplace-installed-extension-actions";
import type {
  DesktopExtensionAuthorization,
  DesktopMarketplaceCatalogEntry,
} from "@spiritagent/api/types";
import { UiTestProviders } from "./ui-test-providers";

function makeInstalledEntry(
  authorizations?: DesktopExtensionAuthorization[],
): DesktopMarketplaceCatalogEntry {
  return {
    id: "built-in/demo-connector",
    sourceId: "built-in",
    sourceName: "Built-in",
    name: "demo-connector",
    displayName: "Demo Connector",
    version: "1.0.0",
    artifactKind: "local",
    supportedHosts: ["desktop"],
    installed: true,
    enabled: true,
    updateAvailable: false,
    ...(authorizations ? { authorizations } : {}),
  } as DesktopMarketplaceCatalogEntry;
}

afterEach(() => {
  cleanup();
});

describe("MarketplaceInstalledExtensionActions authorization tri-state", () => {
  test("hides Authorize button while configured is undefined (cold-start metadata-only warmup)", async () => {
    const item = makeInstalledEntry([{ id: "oauth", displayName: "OAuth", action: "authorize" }]);

    render(
      <UiTestProviders>
        <MarketplaceInstalledExtensionActions
          item={item}
          authorizationVariant="outline"
          onToggleEnabled={vi.fn()}
          onRequestUninstall={vi.fn()}
          onAuthorize={vi.fn()}
        />
      </UiTestProviders>,
    );

    expect(screen.queryByRole("button", { name: /authorize/i })).toBeNull();

    fireEvent.pointerDown(screen.getByTitle(/more actions/i), { button: 0, ctrlKey: false });
    expect(await screen.findByRole("menuitem", { name: /disable/i })).toBeTruthy();
    expect(screen.queryByRole("menuitem", { name: /authorization options/i })).toBeNull();
  });

  test("shows Authorize button when configured is explicitly false", () => {
    const onAuthorize = vi.fn();
    const authorization: DesktopExtensionAuthorization = {
      id: "oauth",
      displayName: "OAuth",
      action: "authorize",
      configured: false,
    };
    const item = makeInstalledEntry([authorization]);

    render(
      <UiTestProviders>
        <MarketplaceInstalledExtensionActions
          item={item}
          authorizationVariant="outline"
          onToggleEnabled={vi.fn()}
          onRequestUninstall={vi.fn()}
          onAuthorize={onAuthorize}
        />
      </UiTestProviders>,
    );

    const button = screen.getByRole("button", { name: /authorize/i });
    expect(button.getAttribute("data-authorization-configured")).toBe("false");
    fireEvent.click(button);
    expect(onAuthorize).toHaveBeenCalledWith(item, authorization);
  });

  test("hides Authorize button and exposes Authorization Options in overflow menu when configured is true", async () => {
    const onAuthorize = vi.fn();
    const authorization: DesktopExtensionAuthorization = {
      id: "oauth",
      displayName: "OAuth",
      action: "authorize",
      configured: true,
    };
    const item = makeInstalledEntry([authorization]);

    render(
      <UiTestProviders>
        <MarketplaceInstalledExtensionActions
          item={item}
          authorizationVariant="outline"
          onToggleEnabled={vi.fn()}
          onRequestUninstall={vi.fn()}
          onAuthorize={onAuthorize}
        />
      </UiTestProviders>,
    );

    expect(screen.queryByRole("button", { name: /authorize/i })).toBeNull();

    fireEvent.pointerDown(screen.getByTitle(/more actions/i), { button: 0, ctrlKey: false });
    const optionsItem = await screen.findByRole("menuitem", { name: /authorization options/i });
    fireEvent.click(optionsItem);
    expect(onAuthorize).toHaveBeenCalledWith(item, authorization);
  });
});
