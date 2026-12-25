import { expect, it, vi } from "vitest";
import { SPIRIT_CONFIG_SCHEMA_VERSION } from "@spiritagent/config";
import type { ExtensionSpiritConfigCore } from "@spiritagent/config/provider-config";
import type { InspectedProviderInstance, ProviderHostRegistry } from "./registry.js";
import { listModelCatalog, resolveCatalogModel } from "./model-catalog.js";

function fixture(state: "unloaded" | "loading") {
  const config: ExtensionSpiritConfigCore = {
    schemaVersion: SPIRIT_CONFIG_SCHEMA_VERSION,
    providers: ["selected", "unrelated"].map((id) => ({
      id,
      extensionId: "local/fixture",
      provider: "fixture",
      config: {},
    })),
  };
  let loaded = false;
  const registry = {
    inspectInstances: async ({
      providers,
    }: ExtensionSpiritConfigCore): Promise<InspectedProviderInstance[]> =>
      providers.map(({ id, extensionId, provider }) => {
        const ready = loaded && id === "selected";
        const name = ready ? "studio::art" : "manual";
        return {
          id,
          extensionId,
          provider,
          enabled: true,
          status: "ready",
          credentialsConfigured: true,
          configErrors: [],
          contribution: {
            extensionId,
            providerId: provider,
            displayName: "Fixture",
            defaultDisplayName: "Fixture",
            iconMonochrome: true,
            featured: false,
            capabilities: id === "selected" ? ["chat"] : [],
            models: { catalog: true, manual: true },
            credentialSlots: [],
            connectForm: { fields: [] },
            catalogTtlMs: 60000,
          },
          catalog: { state: ready ? "ready" : state, refreshing: !ready && state === "loading" },
          models: [
            {
              name,
              isManual: !ready,
              inCatalog: ready,
              profileSource: ready ? "catalog" : "unknown",
              profile: ready
                ? { name, source: "catalog", capabilities: ["imageGeneration"] }
                : undefined,
            },
          ],
        };
      }),
    refreshCatalog: vi.fn(async (scope: ExtensionSpiritConfigCore, id: string) => {
      expect(scope.providers.map((provider) => provider.id)).toEqual(["selected"]);
      expect(id).toBe("selected");
      loaded = true;
      return undefined;
    }),
  } satisfies Pick<ProviderHostRegistry, "inspectInstances" | "refreshCatalog">;
  return { config, registry };
}

it.each(["unloaded", "loading"] as const)(
  "waits only for the exact missing model's %s catalog",
  async (state) => {
    const { config, registry } = fixture(state);
    expect((await listModelCatalog(config, registry)).map(({ id }) => id)).toEqual([
      "selected::manual",
    ]);
    await resolveCatalogModel(config, registry, "selected::manual", "languageModel");
    await expect(
      resolveCatalogModel(config, registry, "unrelated::manual", "languageModel"),
    ).rejects.toThrow(/unavailable/);
    await expect(resolveCatalogModel(config, registry, "unknown::studio")).rejects.toThrow(
      /unavailable/,
    );
    expect(registry.refreshCatalog).not.toHaveBeenCalled();
    const model = await resolveCatalogModel(
      config,
      registry,
      "selected::studio::art",
      "imageGeneration",
    );
    expect(model.ref).toEqual({ providerId: "selected", name: "studio::art" });
    await expect(resolveCatalogModel(config, registry, model.id, "languageModel")).rejects.toThrow(
      /does not support/,
    );
    await expect(resolveCatalogModel(config, registry, "selected::missing")).rejects.toThrow(
      /unavailable/,
    );
    expect(registry.refreshCatalog).toHaveBeenCalledTimes(1);
  },
);
