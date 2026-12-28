import type {
  ModelPickerModelProfile,
  ModelPickerProfile,
  ProviderEntryMeta,
  ProviderPickerCatalogRow,
} from "@spiritagent/ui/model-picker";
import { isElectronHostBridgeAvailable } from "@/adapters/electron";
import { supportsConversationModel } from "@spiritagent/api/provider-readiness";
import type {
  ConversationSnapshot,
  ProviderContributionSummaryDto,
  ProviderInspectedInstanceDto,
  ProviderInspectedModelDto,
} from "@spiritagent/api/types";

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
  if (isElectronHostBridgeAvailable()) {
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

export function providerInstanceLabel(
  instance: Pick<ProviderInspectedInstanceDto, "id" | "label" | "provider">,
  contributionName: string | undefined,
): string {
  return instance.label?.trim() || contributionName || instance.provider || instance.id;
}

export function toProviderEntryMetas(
  instances: readonly ProviderInspectedInstanceDto[] | undefined,
  catalog: readonly ProviderContributionSummaryDto[] | undefined,
): ProviderEntryMeta[] {
  const catalogByExtensionAndProvider = new Map(
    (catalog ?? []).map((item) => [contributionSelectionKey(item), item] as const),
  );
  const catalogByProviderId = new Map(
    (catalog ?? []).map((item) => [item.providerId, item] as const),
  );
  return (instances ?? []).map((instance) => {
    const contribution =
      instance.contribution ??
      catalogByExtensionAndProvider.get(`${instance.extensionId}::${instance.provider}`) ??
      catalogByProviderId.get(instance.provider);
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

function inspectedModelToPickerProfile(
  instance: ProviderInspectedInstanceDto,
  model: ProviderInspectedModelDto,
): ModelPickerModelProfile {
  const operations = instance.modelCapabilities
    ?.filter(({ id }) => model.profile?.capabilities.includes(id))
    .map(({ id, displayName, description }) => ({ id, displayName, description }));
  // A manual entry without declared capabilities may not have a resolved profile.
  const { displayName, contextLength } = model.profile ?? model.manualProfile ?? {};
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
        ...(model.profile.pricing !== undefined ? { pricing: model.profile.pricing } : {}),
      }
    : undefined;

  return {
    providerId: instance.id,
    ref: { providerId: instance.id, name: model.name },
    name: model.name,
    ...(displayName ? { displayName } : {}),
    ...(resolved !== undefined ? { profile: resolved } : {}),
    ...(operations?.length ? { modelCapabilities: operations } : {}),
    profileSource: model.profileSource,
    inCatalog: model.inCatalog,
    isManual: model.isManual,
    ...(model.knobsError ? { knobsError: model.knobsError } : {}),
    ...(model.knobsErrorField ? { knobsErrorField: model.knobsErrorField } : {}),
    ...(model.preferences?.effort !== undefined ? { effort: model.preferences.effort } : {}),
    ...(model.preferences?.thinkingEnabled !== undefined
      ? { thinkingEnabled: model.preferences.thinkingEnabled }
      : {}),
    ...(model.preferences?.serviceTier !== undefined
      ? { serviceTier: model.preferences.serviceTier }
      : {}),
    ...(model.preferences?.mode !== undefined ? { mode: model.preferences.mode } : {}),
    ...(resolved?.capabilities ? { capabilities: resolved.capabilities } : {}),
    ...(contextLength !== undefined ? { contextLength } : {}),
    ...(resolved?.outputLimit !== undefined ? { outputLimit: resolved.outputLimit } : {}),
  };
}

/** Session overrides belong to one conversation, even when two panes use the same model. */
export function pickerModelsForThread(
  models: ModelPickerModelProfile[],
  model: ConversationSnapshot["threadModel"],
): ModelPickerModelProfile[] {
  if (!model?.options) return models;
  return models.map((entry) =>
    entry.providerId === model.providerId && entry.name === model.name
      ? { ...entry, ...model.options }
      : entry,
  );
}

export function canUseForConversation(
  model: ModelPickerModelProfile,
  contribution: ProviderContributionSummaryDto | undefined,
): boolean {
  return supportsConversationModel(model, {
    capabilities: contribution?.capabilities ?? [],
    modelCapabilities: model.modelCapabilities,
  });
}

export function canSelectProviderModels(instance: ProviderInspectedInstanceDto): boolean {
  return (
    instance.enabled &&
    instance.status === "ready" &&
    instance.credentialsConfigured &&
    !instance.configErrors.length
  );
}

export function buildNeutralPickerModels(
  instances: readonly ProviderInspectedInstanceDto[] | undefined,
  options?: { includeUnavailable?: boolean },
): ModelPickerModelProfile[] {
  const includeUnavailable = options?.includeUnavailable ?? false;
  const models: ModelPickerModelProfile[] = [];
  for (const instance of instances ?? []) {
    if (!includeUnavailable && !canSelectProviderModels(instance)) {
      continue;
    }
    if (Array.isArray(instance.models)) {
      for (const model of instance.models) {
        const entry = inspectedModelToPickerProfile(instance, model);
        if (includeUnavailable || canUseForConversation(entry, instance.contribution)) {
          models.push(entry);
        }
      }
    }
  }
  return models;
}
