import type { ModelRef } from "@spiritagent/config";
import type {
  ProviderCredentialChannel,
  ProviderInstanceConfigEntry,
  ProviderModelIntentEntry,
} from "@spiritagent/config/provider-config";
import type {
  ConnectFormDefinition,
  JsonObject,
  KnobValidationField,
  ModelProfile,
  ModelProfileSource,
  ProviderAssetRef,
  ProviderConfigSchema,
  ProviderCredentialSlotDeclaration,
  ProviderImageGenerationResult,
  ProviderManifestCapability,
  ProviderVideoGenerationResult,
  ResolvedModelProfile,
} from "@spiritagent/provider";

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
  models: { catalog: boolean; manual: boolean };
  credentialSlots: ProviderCredentialSlotDeclaration[];
  configSchema?: ProviderConfigSchema;
  connectForm: ConnectFormDefinition;
  authorization?: string;
  setupView?: string;
  catalogTtlMs: number;
}

export interface ProviderInspectedModelDto {
  name: string;
  selection: ProviderModelIntentEntry;
  profile: ResolvedModelProfile | undefined;
  profileSource: ModelProfileSource;
  delisted: boolean;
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
  configErrors: string[];
  models: ProviderInspectedModelDto[];
}

/** Sanitized provider instance entry returned across RPC/HTTP boundaries (no plaintext secrets). */
export type ProviderInstanceSummaryDto = Omit<ProviderInstanceConfigEntry, "credentials"> & {
  credentialSlots?: string[];
};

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
  legacyConfig?: boolean;
  activeModel?: ModelRef;
  secondaryLanguageModel?: ModelRef;
  imageGenerationModel?: ModelRef;
  videoGenerationModel?: ModelRef;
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
  models?: ProviderModelIntentEntry[];
  setActiveModel?: ModelRef | boolean;
  skipTestConnection?: boolean;
  primeCatalog?: boolean;
}

export interface ProviderConnectResponse {
  instance: ProviderInstanceSummaryDto;
  activeModel?: ModelRef;
  secondaryLanguageModel?: ModelRef;
  imageGenerationModel?: ModelRef;
  videoGenerationModel?: ModelRef;
}

export interface ProviderUpdateInstanceRequest {
  instanceId: string;
  label?: string | null;
  enabled?: boolean;
  config?: JsonObject;
  credentials?: Record<string, string | null>;
  credentialChannels?: Record<string, ProviderCredentialChannel> | null;
  models?: ProviderModelIntentEntry[];
}

export interface ProviderUpdateInstanceResponse {
  instance: ProviderInstanceSummaryDto;
  clearedRoles: string[];
}

export interface ProviderDisconnectRequest {
  instanceId: string;
  extraCredentialSlots?: string[];
}

export interface ProviderDisconnectResponse {
  removed: ProviderInstanceSummaryDto;
  clearedRoles: string[];
  deletedCredentialSlots: string[];
}

export interface ProviderTestConnectionRequest {
  instanceId: string;
}

export interface ProviderTestConnectionResponse {
  ok: true;
}

export interface ProviderModelsListRequest {
  instanceId: string;
}

export interface ProviderModelsListResponse {
  instanceId: string;
  models: ProviderInspectedModelDto[];
  catalogModels: ModelProfile[];
  fetchedAtUnixMs?: number;
  stale?: boolean;
}

export interface ProviderModelsRefreshRequest {
  instanceId: string;
  force?: boolean;
}

export interface ProviderModelsRefreshResponse {
  instanceId: string;
  models: ModelProfile[];
  fetchedAtUnixMs?: number;
}

export interface ProviderModelsAddRequest {
  instanceId: string;
  models: ProviderModelIntentEntry[];
  setActiveModel?: ModelRef | boolean;
}

export interface ProviderModelsAddResponse {
  instance: ProviderInstanceSummaryDto;
  added: string[];
}

export interface ProviderModelsRemoveRequest {
  instanceId: string;
  modelName: string;
}

export interface ProviderModelsRemoveResponse {
  instance: ProviderInstanceSummaryDto;
  removed: boolean;
  clearedRoles: string[];
}

export interface ProviderModelsUpdateRequest {
  instanceId: string;
  model: ProviderModelIntentEntry;
}

export interface ProviderModelsUpdateResponse {
  instance: ProviderInstanceSummaryDto;
  model: ProviderModelIntentEntry;
}

/** Sanitized authorization step sent across RPC/HTTP (plaintext credentials are never exposed). */
export type ProviderAuthorizationStepDto =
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

export interface ProviderMediaGenerateImageRequest {
  instanceId?: string;
  model?: string;
  prompt: string;
  size?: string;
  aspectRatio?: string;
  count?: number;
  outputFormat?: string;
  referenceImages?: ProviderAssetRef[];
}

export type ProviderMediaGenerateImageResponse = ProviderImageGenerationResult;

export interface ProviderMediaGenerateVideoRequest {
  instanceId?: string;
  model?: string;
  prompt: string;
  durationSeconds?: number;
  aspectRatio?: string;
  resolution?: string;
  referenceImages?: ProviderAssetRef[];
}

export type ProviderMediaGenerateVideoResponse = ProviderVideoGenerationResult;

export interface ProviderCodeCompletionRpcRequest {
  instanceId?: string;
  model?: string;
  workspaceRoot: string;
  relativePath: string;
  languageId?: string;
  documentText: string;
  cursorLine: number;
  cursorColumn: number;
  recentEditsText?: string;
  recentEditsTruncated?: boolean;
}

export interface ProviderWorktreeGenerateNamesRequest {
  instanceId?: string;
  model?: string;
  task: string;
  baseBranch: string;
  repoRoot: string;
  workspaceRoot?: string;
  systemContext?: string[];
}

export interface ProviderWorktreeGenerateNamesResponse {
  worktreeName: string;
  branchName: string;
}

export interface ProviderMigrateRequest {
  dryRun?: boolean;
}

export interface ProviderMigrateResponse {
  migrated: boolean;
  dryRun: boolean;
  reason?: "missing" | "already-migrated";
  migratedProviderIds: string[];
  skippedProviders: Array<{ id: string; reason: string }>;
  unmappedFields: Array<{ instanceId: string; fields: string[] }>;
  migratedKeyringAccounts: Array<{ from: string; to: string }>;
  removedAgentsProviderTools: boolean;
  clearedRoleRefs: string[];
}
