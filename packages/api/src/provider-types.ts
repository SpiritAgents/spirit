import type { ModelRef } from "@spiritagent/config";
import type {
  ProviderCredentialChannel,
  ProviderInstanceConfigEntry,
  ProviderManualModelEntry,
  ProviderModelPreferences,
  ProviderModelPreferencesPatch,
} from "@spiritagent/config/provider-config";
import type {
  ConnectFormDefinition,
  JsonObject,
  KnobValidationField,
  ResolvedModelCapability,
  ModelProfile,
  ModelProfileOverride,
  ModelProfileSource,
  ProviderConfigSchema,
  ProviderConnectionResult,
  ProviderCredentialSlotDeclaration,
  ProviderManifestCapability,
  ProviderInstallStep,
  ResolvedModelProfile,
} from "@spiritagent/provider";

export type { ProviderManualModelEntry, ProviderModelPreferences, ProviderModelPreferencesPatch };

export type ProviderUnavailableReasonDto =
  | "extension-missing"
  | "extension-disabled"
  | "contribution-missing"
  | "activation-failed"
  | "capability-mismatch"
  | "instance-disabled";

export interface ProviderContributionSummaryDto {
  extensionId: string;
  providerId: string;
  displayName: string;
  defaultDisplayName: string;
  iconDataUrl?: string;
  iconMonochrome: boolean;
  featured: boolean;
  capabilities: ProviderManifestCapability[];
  modelCapabilities?: ResolvedModelCapability[];
  models: { catalog: boolean; manual: boolean };
  credentialSlots: ProviderCredentialSlotDeclaration[];
  configSchema?: ProviderConfigSchema;
  connectForm: ConnectFormDefinition;
  authorization?: string;
  setupView?: string;
  catalogTtlMs: number;
}

export interface ProviderCatalogStatusDto {
  state: "unloaded" | "loading" | "ready" | "empty";
  refreshing: boolean;
  fetchedAtUnixMs?: number;
  stale?: boolean;
}

export interface ProviderInspectedModelDto {
  name: string;
  inCatalog: boolean;
  isManual: boolean;
  preferences?: ProviderModelPreferences;
  manualProfile?: ModelProfileOverride;
  profile: ResolvedModelProfile | undefined;
  profileSource: ModelProfileSource;
  knobsError?: string;
  knobsErrorField?: KnobValidationField;
}

export interface ProviderInspectedInstanceDto {
  id: string;
  extensionId: string;
  provider: string;
  label?: string;
  enabled: boolean;
  status: "ready" | "unavailable";
  unavailableReason?: ProviderUnavailableReasonDto;
  unavailableDetail?: string;
  contribution?: ProviderContributionSummaryDto;
  credentialsConfigured: boolean;
  configErrors: string[];
  models: ProviderInspectedModelDto[];
  modelCapabilities?: ResolvedModelCapability[];
  catalog?: ProviderCatalogStatusDto;
}

/** Sanitized provider instance entry returned across RPC/HTTP boundaries (no plaintext secrets). */
export type ProviderInstanceSummaryDto = Omit<ProviderInstanceConfigEntry, "credentials"> & {
  credentialSlots?: string[];
};

export interface ProviderChangedNotification {
  reason: "config" | "catalog" | "auth";
  instanceId?: string;
}

export interface ProviderListCatalogRequest {
  locale?: string;
}

export interface ProviderListCatalogResponse {
  items: ProviderContributionSummaryDto[];
}

export interface ProviderListInstancesRequest {
  locale?: string;
}

export interface ProviderListInstancesResponse {
  instances: ProviderInspectedInstanceDto[];
  activeModel?: ModelRef;
}

export interface ProviderConnectRequest {
  extensionId: string;
  providerId: string;
  instanceId?: string;
  requestedSlug?: string;
  label?: string;
  enabled?: boolean;
  config?: JsonObject;
  credentials?: Record<string, string>;
  credentialChannels?: Record<string, ProviderCredentialChannel>;
  manualModels?: ProviderManualModelEntry[];
  setActiveModel?: ModelRef | boolean;
  skipTestConnection?: boolean;
  primeCatalog?: boolean;
}

export interface ProviderConnectResponse extends ProviderConnectionResult {
  instance: ProviderInstanceSummaryDto;
  activeModel?: ModelRef;
}

export interface ProviderDisconnectRequest {
  instanceId: string;
  extraCredentialSlots?: string[];
}

export interface ProviderDisconnectResponse {
  removed: ProviderInstanceSummaryDto;
  activeModelCleared: boolean;
  deletedCredentialSlots: string[];
}

export interface ProviderModelsListRequest {
  instanceId: string;
}

export interface ProviderModelsListResponse {
  instanceId: string;
  models: ProviderInspectedModelDto[];
  catalog?: ProviderCatalogStatusDto;
}

export interface ProviderModelsRefreshRequest {
  instanceId: string;
  force?: boolean;
}

export interface ProviderModelsRefreshResponse {
  instanceId: string;
  models: ProviderInspectedModelDto[];
  catalog?: ProviderCatalogStatusDto;
}

export interface ProviderManualModelsAddRequest {
  instanceId: string;
  models: ProviderManualModelEntry[];
  setActiveModel?: ModelRef | boolean;
}

export interface ProviderManualModelsAddResponse {
  instance: ProviderInstanceSummaryDto;
  added: string[];
}

export interface ProviderManualModelsReplaceRequest {
  instanceId: string;
  /** Entries seen when the editor opened, checked under the config lock. */
  expectedModels: ProviderManualModelEntry[];
  models: ProviderManualModelEntry[];
}

export interface ProviderManualModelsReplaceResponse {
  instance: ProviderInstanceSummaryDto;
  activeModelCleared: boolean;
}

export interface ProviderManualModelsRemoveRequest {
  instanceId: string;
  modelName: string;
}

export interface ProviderManualModelsRemoveResponse {
  instance: ProviderInstanceSummaryDto;
  removed: boolean;
  activeModelCleared: boolean;
}

export interface ProviderModelsUpdatePreferencesRequest {
  instanceId: string;
  modelName: string;
  patch: ProviderModelPreferencesPatch;
}

export interface ProviderModelsUpdatePreferencesResponse {
  instance: ProviderInstanceSummaryDto;
  modelName: string;
  preferences?: ProviderModelPreferences;
}

export interface ProviderModelsDescribeRequest {
  instanceId: string;
  modelName: string;
}

export interface ProviderModelsDescribeResponse {
  profile?: ModelProfile;
}

/** Sanitized authorization step sent across RPC/HTTP (plaintext credentials are never exposed). */
export type ProviderAuthorizationStepDto =
  | ProviderInstallStep
  | { type: "waiting"; message?: string }
  | { type: "authorization-code"; url: string; message?: string }
  | {
      type: "open-url";
      url: string;
      requiresLoopback?: boolean;
      message?: string;
    }
  | {
      type: "device-code";
      verificationUrl: string;
      userCode: string;
      expiresInSeconds?: number;
      message?: string;
    }
  | {
      type: "completed";
      accountLabel?: string;
      credentialSlots: string[];
      configPatch?: JsonObject;
    }
  | {
      type: "failed";
      message: string;
      code?: string;
    };

export type ProviderAuthorizationSessionStatusDto =
  | "running"
  | "completed"
  | "failed"
  | "cancelled";

export interface ProviderAuthBeginRequest {
  extensionId: string;
  providerId: string;
  instanceId?: string;
  requestedSlug?: string;
  config?: JsonObject;
  loopbackAvailable?: boolean;
}

export interface ProviderAuthBeginResponse {
  sessionId: string;
  instanceId: string;
  status: ProviderAuthorizationSessionStatusDto;
  step?: ProviderAuthorizationStepDto;
  configPatch?: JsonObject;
}

export interface ProviderAuthPollRequest {
  sessionId: string;
  /** One-use reply to the current authorization-code step. Never included in snapshots. */
  authorizationCode?: string;
  /** The request ID of the install-required prompt explicitly accepted by the user. */
  confirmInstall?: string;
  /** When false, returns the latest snapshot without advancing the authorization generator. */
  advance?: boolean;
}

export interface ProviderAuthPollResponse {
  sessionId: string;
  extensionId: string;
  providerId: string;
  instanceId: string;
  status: ProviderAuthorizationSessionStatusDto;
  step?: ProviderAuthorizationStepDto;
  configPatch?: JsonObject;
}

export interface ProviderAuthCancelRequest {
  sessionId: string;
}

export interface ProviderAuthCancelResponse {
  ok: true;
}
