import type {
  EffortToken,
  ModelCatalogEntry,
  ModelCatalogHint,
  ModelCatalogPricing,
  ModelPickerModelProfile,
  ModelPickerProfile,
  ModelServiceTierProfile,
  ProviderEntryMeta,
  ProviderPickerCatalogRow,
} from "@spiritagent/ui/model-picker";
import type {
  DesktopSnapshot,
  ProviderContributionSummaryDto,
  ProviderInspectedInstanceDto,
  ProviderInspectedModelDto,
} from "@/types";

export type ConnectFormFieldDto = ProviderContributionSummaryDto["connectForm"]["fields"][number];

export type ConnectFormTextValue = ConnectFormFieldDto["label"];

export function resolveConnectFormText(value: ConnectFormTextValue | undefined): string {
  if (typeof value === "string") {
    return value;
  }
  if (value && typeof value === "object" && typeof value.message === "string") {
    return value.message;
  }
  return "";
}

export function isConnectFormFieldVisible(
  field: Pick<ConnectFormFieldDto, "visibleWhen">,
  values: Readonly<Record<string, unknown>>,
): boolean {
  const rule = field.visibleWhen;
  if (!rule) {
    return true;
  }
  const actual = values[rule.field];
  if (rule.equals !== undefined) {
    return actual === rule.equals;
  }
  if (rule.in !== undefined) {
    return rule.in.some((candidate) => candidate === actual);
  }
  return true;
}

export function buildInitialConnectFormValues(
  contribution: ProviderContributionSummaryDto,
  existingConfig?: Record<string, unknown>,
): Record<string, string | boolean> {
  const values: Record<string, string | boolean> = {};
  for (const field of contribution.connectForm.fields) {
    const existing = field.target === "config" ? existingConfig?.[field.key] : undefined;
    if (field.kind === "boolean") {
      if (typeof existing === "boolean") {
        values[field.key] = existing;
      } else if (typeof field.default === "boolean") {
        values[field.key] = field.default;
      } else {
        values[field.key] = false;
      }
      continue;
    }
    if (existing !== undefined && existing !== null) {
      values[field.key] = String(existing);
    } else if (field.default !== undefined && field.default !== null) {
      values[field.key] = String(field.default);
    } else if (field.kind === "select" && field.options && field.options.length > 0) {
      values[field.key] = field.options[0].value;
    } else {
      values[field.key] = "";
    }
  }
  return values;
}

export function hasRequiredPreConnectFields(
  contribution: ProviderContributionSummaryDto,
  values: Readonly<Record<string, unknown>>,
): boolean {
  return contribution.connectForm.fields.some((field) => {
    if (!field.required || !isConnectFormFieldVisible(field, values)) {
      return false;
    }
    return true;
  });
}

export function isLocalLoopbackHost(): boolean {
  if (typeof window === "undefined") {
    return true;
  }
  if (window.spiritDesktop !== undefined) {
    return true;
  }
  const host = window.location.hostname.trim().toLowerCase();
  return host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]";
}

export function contributionSelectionKey(
  contribution: Pick<ProviderContributionSummaryDto, "extensionId" | "providerId">,
): string {
  return `${contribution.extensionId}::${contribution.providerId}`;
}

export function toProviderPickerCatalogRows(
  catalog: readonly ProviderContributionSummaryDto[],
): ProviderPickerCatalogRow[] {
  return catalog.map((item) => ({
    id: item.providerId,
    label: item.displayName,
    ...(item.featured ? { featured: true } : {}),
    ...(item.iconDataUrl ? { iconDataUrl: item.iconDataUrl } : {}),
    iconMonochrome: item.iconMonochrome,
  }));
}

export function toProviderEntryMetas(
  instances: readonly ProviderInspectedInstanceDto[] | undefined,
  snapshotProviders: DesktopSnapshot["config"]["providers"] | undefined,
  catalog: readonly ProviderContributionSummaryDto[] | undefined,
): ProviderEntryMeta[] {
  const catalogByProviderId = new Map(
    (catalog ?? []).map((item) => [item.providerId, item] as const),
  );
  if (instances && instances.length > 0) {
    return instances.map((instance) => {
      const contribution = instance.contribution ?? catalogByProviderId.get(instance.provider);
      return {
        id: instance.id,
        ...(instance.label ? { label: instance.label } : {}),
        ...(contribution?.displayName ? { displayName: contribution.displayName } : {}),
        ...(contribution?.iconDataUrl ? { iconDataUrl: contribution.iconDataUrl } : {}),
        ...(contribution ? { iconMonochrome: contribution.iconMonochrome } : {}),
        status: instance.status,
      };
    });
  }
  return (snapshotProviders ?? []).map((provider) => {
    const contribution = catalogByProviderId.get(provider.id);
    return {
      id: provider.id,
      ...(provider.label ? { label: provider.label } : {}),
      ...(contribution?.displayName ? { displayName: contribution.displayName } : {}),
      ...(contribution?.iconDataUrl ? { iconDataUrl: contribution.iconDataUrl } : {}),
      ...(contribution ? { iconMonochrome: contribution.iconMonochrome } : {}),
    };
  });
}

function inspectedModelToPickerProfile(
  instanceId: string,
  model: ProviderInspectedModelDto,
): ModelPickerModelProfile {
  const resolved: ModelPickerProfile | undefined = model.profile
    ? {
        name: model.profile.name,
        ...(model.profile.displayName ? { displayName: model.profile.displayName } : {}),
        ...(model.profile.description ? { description: model.profile.description } : {}),
        capabilities: [...model.profile.capabilities],
        ...(model.profile.contextLength !== undefined
          ? { contextLength: model.profile.contextLength }
          : {}),
        ...(model.profile.outputLimit !== undefined
          ? { outputLimit: model.profile.outputLimit }
          : {}),
        ...(model.profile.effort !== undefined ? { effort: model.profile.effort } : {}),
        ...(model.profile.thinking !== undefined ? { thinking: model.profile.thinking } : {}),
        ...(model.profile.serviceTiers !== undefined
          ? { serviceTiers: model.profile.serviceTiers }
          : {}),
        ...(model.profile.modes !== undefined ? { modes: [...model.profile.modes] } : {}),
        ...(model.profile.applyPatch !== undefined ? { applyPatch: model.profile.applyPatch } : {}),
        ...(model.profile.dataPolicy !== undefined ? { dataPolicy: model.profile.dataPolicy } : {}),
        ...(model.profile.audioInputSupport !== undefined
          ? { audioInputSupport: model.profile.audioInputSupport }
          : {}),
        ...(model.profile.pricing !== undefined
          ? { pricing: model.profile.pricing as ModelCatalogPricing }
          : {}),
      }
    : undefined;

  return {
    providerId: instanceId,
    ref: { providerId: instanceId, name: model.name },
    name: model.name,
    ...(model.profile?.displayName ? { displayName: model.profile.displayName } : {}),
    ...(resolved !== undefined ? { profile: resolved } : {}),
    profileSource: model.profileSource,
    ...(model.delisted ? { delisted: true } : {}),
    ...(model.knobsError ? { knobsError: model.knobsError } : {}),
    ...(model.knobsErrorField ? { knobsErrorField: model.knobsErrorField } : {}),
    ...(model.selection.effort !== undefined ? { effort: model.selection.effort } : {}),
    ...(model.selection.thinkingEnabled !== undefined
      ? { thinkingEnabled: model.selection.thinkingEnabled }
      : {}),
    ...(model.selection.serviceTier !== undefined
      ? { serviceTier: model.selection.serviceTier }
      : {}),
    ...(model.selection.mode !== undefined ? { mode: model.selection.mode } : {}),
    ...(resolved?.capabilities ? { capabilities: resolved.capabilities } : {}),
    ...(resolved?.contextLength !== undefined ? { contextLength: resolved.contextLength } : {}),
    ...(resolved?.outputLimit !== undefined ? { outputLimit: resolved.outputLimit } : {}),
  };
}

function normalizeLegacyThinkingProfile(
  supportsThinkingType: unknown,
  supportsThinkingSwitch: unknown,
  thinkingSwitch: Record<string, unknown> | undefined,
): ModelPickerProfile["thinking"] {
  if (supportsThinkingType === "only") {
    return { always: true };
  }
  if (!supportsThinkingSwitch) {
    return undefined;
  }
  const defaultState =
    thinkingSwitch?.defaultState === "on" || thinkingSwitch?.defaultState === "off"
      ? thinkingSwitch.defaultState
      : undefined;
  const rawBlocked = thinkingSwitch?.offBlockedEfforts;
  const blockedEfforts =
    Array.isArray(rawBlocked) && rawBlocked.length > 0
      ? (rawBlocked.filter((item): item is string => typeof item === "string") as EffortToken[])
      : undefined;
  return {
    switchable: true,
    ...(defaultState !== undefined ? { defaultState } : {}),
    ...(blockedEfforts?.length ? { blockedEfforts } : {}),
  };
}

function normalizeLegacyServiceTiers(raw: unknown): ModelServiceTierProfile[] | undefined {
  if (!raw) {
    return undefined;
  }
  if (Array.isArray(raw)) {
    const out: ModelServiceTierProfile[] = [];
    for (const item of raw) {
      if (typeof item === "string") {
        out.push({ id: item });
      } else if (
        item &&
        typeof item === "object" &&
        typeof (item as { id?: unknown }).id === "string"
      ) {
        const record = item as { id: string; maxInputTokens?: unknown };
        out.push({
          id: record.id,
          ...(typeof record.maxInputTokens === "number"
            ? { maxInputTokens: record.maxInputTokens }
            : {}),
        });
      }
    }
    return out;
  }
  if (typeof raw === "object") {
    return Object.entries(raw as Record<string, unknown>).map(([id, spec]) => ({
      id,
      ...(spec &&
      typeof spec === "object" &&
      typeof (spec as { maxInputTokens?: unknown }).maxInputTokens === "number"
        ? { maxInputTokens: (spec as { maxInputTokens: number }).maxInputTokens }
        : {}),
    }));
  }
  return undefined;
}

function legacySnapshotModelToPickerProfile(
  model: DesktopSnapshot["config"]["models"][number],
): ModelPickerModelProfile {
  const effortSelection = (model.effort ?? model.reasoningEffort) as EffortToken | undefined;
  const effortValues = (model.supportedEfforts ?? model.supportedReasoningEfforts) as
    | EffortToken[]
    | undefined;
  const thinkingProfile = normalizeLegacyThinkingProfile(
    model.supportsThinkingType,
    model.supportsThinkingSwitch,
    model.thinkingSwitch,
  );
  const serviceTiers = normalizeLegacyServiceTiers(model.serviceTiers);
  const modes = model.supportedReasoningModes ? [...model.supportedReasoningModes] : undefined;

  const hasProfile =
    model.capabilities !== undefined ||
    model.contextLength !== undefined ||
    model.outputLimit !== undefined ||
    (effortValues?.length ?? 0) > 0 ||
    thinkingProfile !== undefined ||
    (serviceTiers?.length ?? 0) > 0 ||
    (modes?.length ?? 0) > 0;

  const profile: ModelPickerProfile | undefined = hasProfile
    ? {
        name: model.name,
        ...(model.capabilities ? { capabilities: [...model.capabilities] } : {}),
        ...(model.contextLength !== undefined ? { contextLength: model.contextLength } : {}),
        ...(model.outputLimit !== undefined ? { outputLimit: model.outputLimit } : {}),
        ...(effortValues?.length
          ? {
              effort: {
                values: effortValues,
                ...(model.defaultEffort ? { default: model.defaultEffort } : {}),
              },
            }
          : {}),
        ...(thinkingProfile ? { thinking: thinkingProfile } : {}),
        ...(serviceTiers?.length ? { serviceTiers } : {}),
        ...(modes?.length ? { modes } : {}),
      }
    : undefined;

  return {
    providerId: model.providerId,
    ref: model.ref,
    name: model.name,
    apiBase: model.apiBase,
    ...(profile ? { profile } : {}),
    profileSource: profile ? "catalog" : "unknown",
    ...(effortSelection !== undefined ? { effort: effortSelection } : {}),
    ...(model.thinkingEnabled !== undefined ? { thinkingEnabled: model.thinkingEnabled } : {}),
    ...(model.serviceTier !== undefined ? { serviceTier: model.serviceTier } : {}),
    ...(model.reasoningMode !== undefined ? { mode: model.reasoningMode } : {}),
    ...(model.capabilities ? { capabilities: [...model.capabilities] } : {}),
    ...(model.contextLength !== undefined ? { contextLength: model.contextLength } : {}),
    ...(model.outputLimit !== undefined ? { outputLimit: model.outputLimit } : {}),
  };
}

/**
 * Normalizes host snapshot `modelCatalogHints` into neutral `ModelCatalogHint[]` (converting any
 * legacy wire-shaped `serviceTiers` or effort fields into neutral `ModelCatalogEntry` profiles).
 */
export function toNeutralCatalogHints(
  hints: DesktopSnapshot["config"]["modelCatalogHints"] | undefined,
): ModelCatalogHint[] | undefined {
  if (!hints) {
    return undefined;
  }
  return hints.map((hint) => ({
    providerId: hint.providerId,
    ...(hint.apiBase ? { apiBase: hint.apiBase } : {}),
    modelIds: [...hint.modelIds],
    ...(hint.fetchedAtUnixMs !== undefined ? { fetchedAtUnixMs: hint.fetchedAtUnixMs } : {}),
    ...(hint.modelCatalog
      ? {
          modelCatalog: hint.modelCatalog.map((entry): ModelCatalogEntry => {
            const serviceTiers = normalizeLegacyServiceTiers(entry.serviceTiers);
            const effortValues = (entry.supportedEfforts ?? entry.supportedReasoningEfforts) as
              | EffortToken[]
              | undefined;
            const thinking = normalizeLegacyThinkingProfile(
              entry.supportsThinkingType,
              entry.supportsThinkingSwitch,
              entry.thinkingSwitch,
            );

            return {
              id: entry.id,
              ...(entry.baseModelId ? { baseModelId: entry.baseModelId } : {}),
              ...(entry.displayName ? { displayName: entry.displayName } : {}),
              ...(entry.description ? { description: entry.description } : {}),
              ...(entry.pricing ? { pricing: entry.pricing as ModelCatalogPricing } : {}),
              ...(entry.capabilities ? { capabilities: [...entry.capabilities] } : {}),
              ...(effortValues?.length
                ? {
                    effort: {
                      values: effortValues,
                      ...(entry.defaultEffort ? { default: entry.defaultEffort } : {}),
                    },
                  }
                : {}),
              ...(thinking ? { thinking } : {}),
              ...(serviceTiers?.length ? { serviceTiers } : {}),
              ...(entry.contextLength !== undefined ? { contextLength: entry.contextLength } : {}),
              ...(entry.outputLimit !== undefined ? { outputLimit: entry.outputLimit } : {}),
              ...(entry.maxCompletionTokens !== undefined
                ? { maxCompletionTokens: entry.maxCompletionTokens }
                : {}),
              ...(entry.architecture ? { architecture: entry.architecture } : {}),
              ...(entry.quantization ? { quantization: entry.quantization } : {}),
              ...(entry.perRequestLimits ? { perRequestLimits: entry.perRequestLimits } : {}),
              ...(entry.regions ? { regions: entry.regions } : {}),
              ...(entry.supportedFeatures ? { supportedFeatures: entry.supportedFeatures } : {}),
              ...(entry.supportedSamplingParameters
                ? { supportedSamplingParameters: entry.supportedSamplingParameters }
                : {}),
              ...(entry.inputModalities ? { inputModalities: entry.inputModalities } : {}),
              ...(entry.outputModalities ? { outputModalities: entry.outputModalities } : {}),
              ...(entry.reasoningField ? { reasoningField: entry.reasoningField } : {}),
              ...(entry.dataPolicy ? { dataPolicy: entry.dataPolicy } : {}),
              ...(entry.audioInputSupport ? { audioInputSupport: entry.audioInputSupport } : {}),
            };
          }),
        }
      : {}),
  }));
}

/**
 * Merges live inspected provider instances (from `provider.listInstances`) with snapshot models
 * into neutral `ModelPickerModelProfile[]` entries for pickers and settings.
 */
export function buildNeutralPickerModels(
  instances: readonly ProviderInspectedInstanceDto[] | undefined,
  snapshotModels: DesktopSnapshot["config"]["models"] | undefined,
  options?: { includeUnavailable?: boolean },
): ModelPickerModelProfile[] {
  const includeUnavailable = options?.includeUnavailable ?? false;
  if (instances && instances.length > 0) {
    const models: ModelPickerModelProfile[] = [];
    const coveredInstances = new Set<string>();
    for (const instance of instances) {
      coveredInstances.add(instance.id);
      if (!includeUnavailable && instance.status === "unavailable") {
        continue;
      }
      if (Array.isArray(instance.models)) {
        for (const model of instance.models) {
          models.push(inspectedModelToPickerProfile(instance.id, model));
        }
      }
    }
    if (snapshotModels && snapshotModels.length > 0) {
      for (const model of snapshotModels) {
        if (!coveredInstances.has(model.providerId)) {
          models.push(legacySnapshotModelToPickerProfile(model));
        }
      }
    }
    return models;
  }
  return (snapshotModels ?? []).map(legacySnapshotModelToPickerProfile);
}
