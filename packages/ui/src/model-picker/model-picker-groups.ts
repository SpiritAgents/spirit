import type {
  ModelCatalogHint,
  ProviderEntryMeta,
  ModelPickerModelProfile,
  ProviderPickerCatalogRow,
} from "./types.js";

export type { ProviderPickerCatalogRow };

export type ModelPickerGroup = {
  providerId: string;
  label: string;
  iconDataUrl?: string;
  iconMonochrome?: boolean;
  status?: "ready" | "unavailable";
  items: ModelPickerModelProfile[];
};

/**
 * Main UI model dropdown: group by provider instance (`providers[].id`); within a group, the order
 * follows the upstream catalog list order from `modelCatalogHints` when present.
 * Group labels come directly from instance metadata or catalog display names (zero ID-keyed i18n).
 */
export function groupModelsForPicker(
  models: readonly ModelPickerModelProfile[],
  catalogHints: readonly ModelCatalogHint[] | undefined,
  providers?: readonly ProviderEntryMeta[],
  catalogItems: readonly ProviderPickerCatalogRow[] = [],
): ModelPickerGroup[] {
  const providerMeta = new Map((providers ?? []).map((entry) => [entry.id, entry] as const));
  const catalogById = new Map(catalogItems.map((entry) => [entry.id, entry] as const));
  const catalogOrder = new Map(catalogItems.map((entry, index) => [entry.id, index] as const));
  const buckets = new Map<string, ModelPickerModelProfile[]>();

  for (const model of models) {
    const providerId = model.providerId || model.ref.providerId;
    const list = buckets.get(providerId) ?? [];
    list.push(model);
    buckets.set(providerId, list);
  }

  const resolveLabel = (providerId: string): string => {
    const meta = providerMeta.get(providerId);
    const catalog = catalogById.get(providerId);
    return meta?.label?.trim() || meta?.displayName?.trim() || catalog?.label?.trim() || providerId;
  };

  const keys = [...buckets.keys()].sort((leftId, rightId) => {
    const leftIndex = catalogOrder.get(leftId);
    const rightIndex = catalogOrder.get(rightId);
    if (leftIndex !== rightIndex) {
      return (
        (leftIndex === undefined ? catalogItems.length : leftIndex) -
        (rightIndex === undefined ? catalogItems.length : rightIndex)
      );
    }
    return resolveLabel(leftId).localeCompare(resolveLabel(rightId));
  });

  return keys.map((providerId) => {
    const meta = providerMeta.get(providerId);
    const catalog = catalogById.get(providerId);
    const items = (buckets.get(providerId) ?? []).slice().sort((a, b) => {
      const orderA = catalogOrderIndex(a.name, providerId, catalogHints);
      const orderB = catalogOrderIndex(b.name, providerId, catalogHints);
      if (orderA !== orderB) {
        return orderA - orderB;
      }
      return a.name.localeCompare(b.name);
    });
    const iconDataUrl = meta?.iconDataUrl ?? catalog?.iconDataUrl;
    const iconMonochrome = meta?.iconMonochrome ?? catalog?.iconMonochrome;
    return {
      providerId,
      label: resolveLabel(providerId),
      ...(iconDataUrl !== undefined ? { iconDataUrl } : {}),
      ...(iconMonochrome !== undefined ? { iconMonochrome } : {}),
      ...(meta?.status !== undefined ? { status: meta.status } : {}),
      items,
    };
  });
}

function catalogOrderIndex(
  name: string,
  providerId: string,
  hints: readonly ModelCatalogHint[] | undefined,
): number {
  const hint = hints?.find((entry) => entry.providerId === providerId);
  if (!hint) {
    return 10_000;
  }
  const idx = hint.modelIds.indexOf(name);
  return idx === -1 ? 10_000 + 1 : idx;
}
