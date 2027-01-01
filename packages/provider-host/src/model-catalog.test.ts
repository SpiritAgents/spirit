import { expect, it, vi } from "vitest";
import { SPIRIT_CONFIG_SCHEMA_VERSION } from "@spiritagent/config";
import type { ExtensionSpiritConfigCore } from "@spiritagent/config/provider-config";
import type { InspectedProviderInstance, ProviderHostRegistry } from "./registry.js";
import { listModelCatalog, resolveCatalogModel } from "./model-catalog.js";
import { computeCredentialFingerprint, computeInstanceConfigHash } from "./profile-archive.js";
import { providerWorkspace, writePreparedProviderExtension } from "./test-helpers.js";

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

it("resolves each possible instance prefix against the same effective catalog as discovery", async () => {
  const { srcDir, manager, createRegistry } = await providerWorkspace();
  const labels = { displayName: "Fixture", description: "Test provider.", keyword: "provider" };
  await writePreparedProviderExtension(srcDir, {
    name: "fixture",
    messages: { "en-US": { metadata: labels, provider: labels } },
    providers: [
      {
        id: "fixture",
        capabilities: ["chat", "catalog"],
        models: { catalog: true, manual: true },
        credentialSlots: [],
      },
    ],
  });
  await manager.installPreparedDirectory({ preparedDirectoryPath: srcDir });
  const registry = createRegistry();
  const name = "studio::art";
  const entry = {
    id: "main",
    extensionId: "built-in/fixture",
    provider: "fixture",
    config: {},
    manualModels: [{ name, profile: { contextLength: 1024 } }, { name: "manual" }],
    modelPreferences: { [name]: { profile: { outputLimit: 512 } } },
  };
  await registry.archive.write({
    instanceId: entry.id,
    extensionId: entry.extensionId,
    provider: entry.provider,
    fetchedAtUnixMs: Date.now(),
    credentialFingerprint: computeCredentialFingerprint({}),
    configHash: computeInstanceConfigHash(entry),
    ttlMs: 60_000,
    models: [{ name, capabilities: ["languageModel", "illustration"], contextLength: 8192 }],
  });
  const config: ExtensionSpiritConfigCore = { schemaVersion: 1, providers: [entry] };
  const id = "main::studio::art";
  const [listed] = await listModelCatalog(config, registry);
  const selected = await resolveCatalogModel(config, registry, id);
  expect(selected).toEqual({ ...listed, modelCapabilities: [] });
  expect(selected.profile).toMatchObject({
    capabilities: ["languageModel"],
    contextLength: 8192,
    outputLimit: 512,
  });
  config.providers.push({ ...entry, id: "main::studio", manualModels: [{ name: "art" }] });
  await expect(resolveCatalogModel(config, registry, id)).rejects.toThrow(/Ambiguous/);
});
