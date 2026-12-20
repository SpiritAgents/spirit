import { modelsInDisplayOrder } from "@spiritagent/api/display-title";
import { modelDisplayTitleFromMap } from "./model-catalog-detail.js";
import type {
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

/** Settings cards and menus share model order but arrange provider groups independently. */
export function groupModelsByProvider(
  models: readonly ModelPickerModelProfile[],
  displayTitleByModelName: ReadonlyMap<string, string>,
): Map<string, ModelPickerModelProfile[]> {
  const buckets = new Map<string, ModelPickerModelProfile[]>();

  for (const model of models) {
    const providerId = model.providerId || model.ref.providerId;
    const list = buckets.get(providerId) ?? [];
    list.push(model);
    buckets.set(providerId, list);
  }
  for (const [providerId, items] of buckets) {
    buckets.set(
      providerId,
      modelsInDisplayOrder(items, (model) =>
        modelDisplayTitleFromMap(model, displayTitleByModelName),
      ),
    );
  }
  return buckets;
}

export function groupModelsForPicker(
  models: readonly ModelPickerModelProfile[],
  displayTitleByModelName: ReadonlyMap<string, string>,
  providers?: readonly ProviderEntryMeta[],
  catalogItems: readonly ProviderPickerCatalogRow[] = [],
): ModelPickerGroup[] {
  const providerMeta = new Map((providers ?? []).map((entry) => [entry.id, entry] as const));
  const catalogById = new Map(catalogItems.map((entry) => [entry.id, entry] as const));
  const catalogOrder = new Map(catalogItems.map((entry, index) => [entry.id, index] as const));
  const buckets = groupModelsByProvider(models, displayTitleByModelName);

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
    const iconDataUrl = meta?.iconDataUrl ?? catalog?.iconDataUrl;
    const iconMonochrome = meta?.iconMonochrome ?? catalog?.iconMonochrome;
    return {
      providerId,
      label: resolveLabel(providerId),
      ...(iconDataUrl !== undefined ? { iconDataUrl } : {}),
      ...(iconMonochrome !== undefined ? { iconMonochrome } : {}),
      ...(meta?.status !== undefined ? { status: meta.status } : {}),
      items: buckets.get(providerId) ?? [],
    };
  });
}
