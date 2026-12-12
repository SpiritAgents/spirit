import type { ModelRef, ProviderEntry } from "@spiritagent/config";

export function v1ConfigFixture(input: {
  providers: ProviderEntry[];
  activeModel: ModelRef;
  extra?: Record<string, unknown>;
}): Record<string, unknown> {
  return {
    schemaVersion: 1,
    providers: input.providers,
    activeModel: input.activeModel,
    ...input.extra,
  };
}

export function customFixtureProvider(
  manualModels: ProviderEntry["manualModels"],
  options?: { id?: string; apiKey?: string },
): ProviderEntry {
  return {
    id: options?.id ?? "fixture",
    extensionId: "built-in/custom",
    provider: "custom",
    config: { protocol: "responses", baseUrl: "https://fixture.invalid/v1" },
    credentials: { apiKey: { value: options?.apiKey ?? "stored-key" } },
    ...(manualModels !== undefined && manualModels.length > 0 ? { manualModels } : {}),
  };
}
