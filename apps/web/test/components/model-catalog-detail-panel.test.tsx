/** @vitest-environment jsdom */

import "./setup";

import { render, screen } from "@testing-library/react";
import { expect, test } from "vitest";

import { ModelCatalogDetailPanel } from "@spiritagent/ui/model-picker";
import { Badge } from "@/components/ui/badge";
import { UiTestProviders } from "./ui-test-providers";

test("renders additional role badges alongside model capabilities", () => {
  render(
    <UiTestProviders>
      <ModelCatalogDetailPanel
        model={{
          name: "secondary-model",
          providerId: "test-provider",
          ref: { providerId: "test-provider", name: "secondary-model" },
          capabilities: ["languageModel", "image"],
        }}
        providerLabel="Provider"
        additionalBadges={
          <Badge variant="secondary" className="text-[10px] text-secondary-foreground">
            Secondary Language Model
          </Badge>
        }
      />
    </UiTestProviders>,
  );

  expect(screen.getByText("Secondary Language Model")).toBeTruthy();
  expect(screen.getByText("Language Model")).toBeTruthy();
  expect(screen.getByText("Image")).toBeTruthy();
});

test("renders description and normalized pricing from resolved model profile without catalogEntry", () => {
  render(
    <UiTestProviders>
      <ModelCatalogDetailPanel
        model={{
          name: "fixture-pro",
          providerId: "test-provider",
          ref: { providerId: "test-provider", name: "fixture-pro" },
          profile: {
            name: "fixture-pro",
            displayName: "Fixture Pro",
            description: "General-purpose reasoning and coding model.",
            capabilities: ["languageModel", "image"],
            contextLength: 200_000,
            pricing: {
              inputPerTokenUsd: "0.000005",
              outputPerTokenUsd: "0.000025",
              cachedInputPerTokenUsd: "0.0000005",
            },
          },
        }}
        providerLabel="Test Provider"
      />
    </UiTestProviders>,
  );

  expect(screen.getByText("General-purpose reasoning and coding model.")).toBeTruthy();
  expect(screen.getByText("$5.00 / M tokens")).toBeTruthy();
  expect(screen.getByText("$25.00 / M tokens")).toBeTruthy();
  expect(screen.getByText("$0.50 / M tokens")).toBeTruthy();
});
