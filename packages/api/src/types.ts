import type {
  ModelEntry,
  ModelRef,
  ProviderEntry,
  SpiritConfigSchemaVersion,
  SpiritModelCapability,
  SpiritModelReasoningMode,
  SpiritServiceTiersDeclaration,
  SpiritTransportKind,
  ThinkingSwitchDeclaration,
} from "@spiritagent/config";
import type { JsonObject } from "@spiritagent/agent-core";
import type { ModelReasoningEffort } from "@spiritagent/agent-core/reasoning-effort";
import type { RemoteControlPendingPairing } from "@spiritagent/remote-control";
export * from "./provider-types.js";
import type {
  EffortSemantics,
  ModelEffort,
  ModelEffortSelection,
} from "@spiritagent/agent-core/model-effort";
import type {
  ProviderListedCatalogCapabilities,
  ProviderListedModelCatalogMetadata,
} from "@spiritagent/agent-core/model-catalog";
import type { ModelServiceTier } from "@spiritagent/agent-core/model-service-tier";
import type {
  BackgroundTaskRecord,
  BackgroundTaskOutputPreview,
  McpAppResourcePayload,
  ToolExecutionHostUi,
  ToolExecutionMcpAppUi,
  LspWriteDiagnosticsUi,
  PermissionMemoryTarget,
  ThinkingCapabilities,
} from "@spiritagent/agent-core";
import type { ToolExecutionFileChangeDiff } from "@spiritagent/agent-core";

import type { DesktopAgentMode } from "@spiritagent/ui/composer";
import type { DesktopAutomationTrigger } from "./lib/automation-trigger.js";
import type { TranslucencyPreference } from "./lib/translucency.js";

export type { DesktopAgentMode };
export type { WorkspaceFileReferenceSuggestionsResult } from "./workspace-file-reference-query.js";
import type { WorkspaceFileReferenceSuggestionsResult } from "./workspace-file-reference-query.js";
import type { ApprovalLevel } from "./approval-level.js";
import type { WorkLocationKind } from "./work-location.js";
import type { LocalFileComposerRoute } from "./local-file-composer-route.js";
import type { DesktopGitSnapshot } from "./git.js";
import type {
  WorkspaceCapabilityTrustDecision,
  WorkspaceCapabilityTrustRequest,
} from "./workspace-trust.js";
import type { ResolvedTask, TaskMenuItem, TaskShellDefinition } from "./tasks.js";

export type {
  ApprovalLevel,
  WorkLocationKind,
  LocalFileComposerRoute,
  WorkspaceCapabilityTrustDecision,
  WorkspaceCapabilityTrustRequest,
};

import type { ComposerChipNavigateMeta } from "./lib/composer-chip-navigate-meta.js";
import type { RichSegment } from "@spiritagent/ui/composer";
import type { ComposerLocalFileAttachmentView } from "@spiritagent/ui/composer";

export type { ModelRef, ModelEntry, ProviderEntry, SpiritConfigSchemaVersion };

export type DesktopWorkspaceBinding = "project" | "none";

/** Web shell identity for `<basic_info>` (page URL from the browser). */
export interface DesktopClientHost {
  kind: "web";
  pageUrl: string;
}

export interface BootstrapRequest {
  workspaceRoot?: string;
  workspaceBinding?: DesktopWorkspaceBinding;
  /** HTTP web host: bind to a background provisional session without stealing desktop foreground. */
  isolateSession?: boolean;
  /** Desktop Web: host identity + page URL for `<basic_info>`. */
  clientHost?: DesktopClientHost;
}

export interface RememberWorkspaceRequest {
  workspaceRoot: string;
}

export interface ForgetWorkspaceRequest {
  workspaceRoot: string;
}

export interface CommitChangesRequest {
  message?: string;
}

export interface CheckoutGitBranchRequest {
  branch: string;
  discardLocalChanges?: boolean;
}

export interface UpdateConfigRequest {
  activeModel: ModelRef;
  imageGenerationModel?: ModelRef;
  videoGenerationModel?: ModelRef;
  secondaryLanguageModel?: ModelRef;
  apiBase: string;
  reasoningEffort?: DesktopModelReasoningEffort;
  effort?: ModelEffortSelection;
  reasoningMode?: DesktopModelReasoningMode;
  /**
   * User thinking on/off state for the active model (model-level; absent = on). Only meaningful
   * when the model declares `supportsThinkingSwitch`; the host rejects the write otherwise.
   */
  thinkingEnabled?: boolean;
  /**
   * Per-model service tier preference for the active model. Absent means no change;
   * `null` clears the stored preference (provider default behavior).
   */
  serviceTier?: ModelServiceTier | null;
  uiLocale?: string;
  apiKey?: string;
  /** Desktop window-level translucent material (Off / Sidebar / All); absent means no change to the saved value. */
  translucency?: TranslucencyPreference;
  /** When off, do not send desktop system notifications (including Windows taskbar attention). Defaults to true. */
  systemNotifications?: boolean;
  /** When off, do not show the menu bar / tray status icon. Defaults to true. */
  trayIcon?: boolean;
  /** Whether first-launch onboarding (OOBE) has completed; absent means no change to the saved value. */
  onboardingCompleted?: boolean;
  /** Absent means no change to the run mode (Agent / Plan / Ask). */
  agentMode?: DesktopAgentMode;
  /** @deprecated Use agentMode. */
  planMode?: boolean;
  /** Absent means no change to the saved Desktop Web remote control config. */
  webHost?: DesktopWebHostConfigUpdate;
  /** Absent means no change to the saved dreams config. */
  dreams?: DesktopDreamConfigUpdate;
  /** Absent means no change to the saved agents config. */
  agents?: DesktopAgentsConfigUpdate;
}

export interface DesktopAgentsConfigUpdate {
  lsp?: {
    enabled?: boolean;
  };
  codeCompletion?: {
    enabled?: boolean;
  };
  attribution?: {
    commit?: {
      enabled?: boolean;
    };
    pr?: {
      enabled?: boolean;
    };
  };
  providerTools?: {
    enabled?: boolean;
  };
  webFetch?: {
    enabled?: boolean;
  };
}

export type DesktopLspProviderStatus = "ready" | "not_found" | "disabled";

export interface DesktopLspProviderSnapshot {
  id: string;
  displayName: string;
  languages: string[];
  status: DesktopLspProviderStatus;
  command?: string;
}

export interface DesktopLspSnapshot {
  userEnabled: boolean;
  active: boolean;
  providers: DesktopLspProviderSnapshot[];
}

export interface DesktopCodeCompletionSnapshot {
  userEnabled: boolean;
}

export interface DesktopAttributionSnapshot {
  commitEnabled: boolean;
  prEnabled: boolean;
}

export interface DesktopWebToolExposureSnapshot {
  providerToolsEnabled: boolean;
  webFetchEnabled: boolean;
}

export interface DesktopWebHostConfigUpdate {
  enabled?: boolean;
  host?: string;
  port?: number;
}

export interface DesktopDreamConfigUpdate {
  enabled?: boolean;
  collectorModel?: ModelRef;
  clearCollectorModel?: boolean;
  debugMode?: boolean;
}

export type DesktopTransportKind = SpiritTransportKind;

/** The wizard's credential form, forwarded to preset materialization (`apiKey` on a non-apiKey preset selects `expressApiBase`). */
export type DesktopProviderCredentialKind = "apiKey" | "bedrock" | "vertex" | "chatgpt-oauth";

/** Model reasoning effort string; declared per model in config (`supportedReasoningEfforts`). */
export type DesktopModelReasoningEffort = ModelReasoningEffort;

/** Shared picker selection: output-effort models and reasoning-effort models use distinct config fields. */
export type DesktopModelEffortSelection = DesktopModelReasoningEffort | ModelEffortSelection;

/** reasoning.mode (standard / pro); `standard` or absent means no mode is sent on the wire. */
export type DesktopModelReasoningMode = SpiritModelReasoningMode;

export type DesktopModelCapability = SpiritModelCapability;

export interface PreviewModelCatalogVideoDurationPricing {
  resolution: string;
  costPerSecondUsd: string;
  audio?: boolean;
}

export interface PreviewModelCatalogExamplePricing {
  priceUsd: string;
  description: string;
}

export interface PreviewModelCatalogPricing {
  inputPerTokenUsd?: string;
  outputPerTokenUsd?: string;
  cachedInputPerTokenUsd?: string;
  imagePerUnitUsd?: string;
  requestPerCallUsd?: string;
  additionalPricing?: Record<string, string>;
  videoDurationPricing?: PreviewModelCatalogVideoDurationPricing[];
  imagePerMegapixelUsd?: string;
  imageExamplePricing?: PreviewModelCatalogExamplePricing;
  videoExamplePricing?: PreviewModelCatalogExamplePricing;
}

export interface PreviewModelCatalogEntry {
  id: string;
  /** Spirit's apply_patch editing function, declared for this specific model. */
  applyPatch?: true;
  transportOverride?: { transportKind: "anthropic"; sdk: "@ai-sdk/anthropic" };
  /** Library model id used only for catalog knowledge lookup; inference keeps `id`. */
  baseModelId?: string;
  displayName?: string;
  description?: string;
  pricing?: PreviewModelCatalogPricing;
  capabilities?: DesktopModelCapability[];
  supportedReasoningEfforts?: DesktopModelReasoningEffort[];
  effortSemantics?: EffortSemantics;
  supportedEfforts?: ModelEffort[];
  defaultEffort?: ModelEffort;
  thinkingCapabilities?: ThinkingCapabilities;
  catalogCapabilities?: ProviderListedCatalogCapabilities;
  /** Additional API-sourced catalog facts retained by preview/cache refresh. */
  catalogMetadata?: ProviderListedModelCatalogMetadata;
  inputModalities?: string[];
  outputModalities?: string[];
  supportedFeatures?: string[];
  supportedSamplingParameters?: string[];
  reasoningField?: string;
  /** Kimi Code `think_efforts.default_effort` when present. */
  defaultReasoningEffort?: DesktopModelReasoningEffort;
  supportedReasoningModes?: DesktopModelReasoningMode[];
  contextLength?: number;
  /** Output token cap reported by the listing; kept separate from `contextLength`. */
  outputLimit?: number;
  maxCompletionTokens?: number;
  supportsThinkingType?: "only";
  supportsThinkingSwitch?: boolean;
  /** Thinking on/off wire encoding folded from model knowledge (companion of `supportsThinkingSwitch`). */
  thinkingSwitch?: ThinkingSwitchDeclaration;
  /** Declared service tier options (simple list or literal wire map) folded from the listing and model knowledge. */
  serviceTiers?: SpiritServiceTiersDeclaration;
  /** Hugging Face Hub media models: Inference Providers routing hint. */
  inferenceProvider?: string;
  /** Aggregator upstream identity fact (Vercel `owned_by` raw, OpenRouter `canonical_slug` author prefix); display metadata only, never persisted onto config models. */
  upstreamProvider?: string;
  /** DeepInfra `is_partner`: partner model (data forwarded to a third party); first version keeps it as catalog metadata only, no filtering. */
  isPartner?: boolean;
  architecture?: {
    modality?: string;
    tokenizer?: string;
    instructType?: string;
  };
  quantization?: string;
  perRequestLimits?: {
    tokensPerMinute?: number;
    requestsPerMinute?: number;
    burstRatio?: number;
  };
  regions?: Array<{ countryCode?: string; name?: string }>;
  /** Muse Standard / Contributor data-use policy; Contributor permits training on submitted data. */
  dataPolicy?: "standard" | "contributor";
  /** Provider-documented partial audio understanding (Muse Spark 1.3). */
  audioInputSupport?: "partial";
}

/** Preview the model ids listed under an endpoint (with a local TTL cache). */
export interface PreviewModelsRequest {
  apiBase: string;
  apiKey: string;
  /** Preset id from agent-core's provider-presets manifest, or `custom`/a custom entry id. */
  provider?: string;
  transportKind?: DesktopTransportKind;
  /** The wizard credential form; mirrors the connect request so both resolve the same apiBase. */
  credentialKind?: DesktopProviderCredentialKind;
  /** Site-based providers such as SiliconFlow: cn / intl. */
  siteId?: string;
  /** Alibaba MaaS `{workspaceId}` template value. */
  workspaceId?: string;
  /** Wizard billing-plan option; materializes into the final apiBase, never persisted. */
  billingPlanId?: string;
  awsRegion?: string;
  accessKeyId?: string;
  secretAccessKey?: string;
  /** Azure `{resourceName}` template value. */
  azureResourceName?: string;
  /** Cloudflare `{accountId}` template value. */
  cloudflareAccountId?: string;
  /** Materialized into the entry's literal `headers` (`cf-aig-gateway-id`), never a persisted scalar field. */
  cloudflareGatewayId?: string;
  vertexProject?: string;
  vertexLocation?: string;
  vertexClientEmail?: string;
  vertexPrivateKey?: string;
  /** When true, ignore the TTL and force an upstream request. */
  forceRefresh?: boolean;
}

export interface PreviewModelsResponse {
  modelIds: string[];
  models?: PreviewModelCatalogEntry[];
  fromCache: boolean;
}

/** Batch-write multiple model ids under the same provider entry (sharing an API Key), for bulk import via provider connections. */
export interface AddProviderModelsRequest {
  /** Existing entry id on reconnect; absent = computed by the wizard's materialization. */
  providerId?: string;
  apiBase: string;
  apiKey: string;
  modelIds: string[];
  modelCatalog?: PreviewModelCatalogEntry[];
  provider?: string;
  transportKind?: DesktopTransportKind;
  /** The wizard credential form; `apiKey` on a non-apiKey preset materializes the express base. */
  credentialKind?: DesktopProviderCredentialKind;
  /** Site-based providers such as SiliconFlow: cn / intl. */
  siteId?: string;
  /** Alibaba MaaS `{workspaceId}` template value. */
  workspaceId?: string;
  /** Wizard billing-plan option; materializes into the final apiBase, never persisted. */
  billingPlanId?: string;
  awsRegion?: string;
  accessKeyId?: string;
  secretAccessKey?: string;
  azureResourceName?: string;
  cloudflareAccountId?: string;
  cloudflareGatewayId?: string;
  vertexProject?: string;
  vertexLocation?: string;
  vertexClientEmail?: string;
  vertexPrivateKey?: string;
  /** Custom provider connection display name; for `custom`, also slugifies into the entry id and `ProviderEntry.label`. */
  customProviderLabel?: string;
}

/** Attached to the snapshot: the most recent model-listing result for a provider entry in the local `model-catalog-cache` (for main-UI grouping and sorting). */
export interface DesktopModelCatalogHint {
  providerId: string;
  apiBase: string;
  modelIds: string[];
  modelCatalog?: PreviewModelCatalogEntry[];
  fetchedAtUnixMs: number;
}

/** Same as CLI `model add`: add a model, write the key, and switch the current model to the new one. */
export interface AddModelRequest {
  /** Existing entry id on reconnect; absent = computed by the wizard's materialization. */
  providerId?: string;
  name: string;
  apiBase: string;
  apiKey: string;
  /** Absent means the entry's materialized default transport. */
  provider?: string;
  transportKind?: DesktopTransportKind;
  reasoningEffort?: ModelEntry["reasoningEffort"];
  effort?: ModelEntry["effort"];
  /** The wizard credential form; `apiKey` on a non-apiKey preset materializes the express base. */
  credentialKind?: DesktopProviderCredentialKind;
  capabilities?: DesktopModelCapability[];
  /** Optional; positive integer; used e.g. as the denominator of the context usage ring. */
  contextLength?: number;
  /** Amazon Bedrock AWS region; required for `amazon-bedrock`. */
  awsRegion?: string;
  /** Site-based provider region (e.g. SiliconFlow cn / intl). */
  siteId?: string;
  workspaceId?: string;
  billingPlanId?: string;
  /** Azure resource name; required for `azure`. */
  azureResourceName?: string;
  cloudflareAccountId?: string;
  cloudflareGatewayId?: string;
  /** Google Vertex GCP project ID. */
  vertexProject?: string;
  /** Google Vertex region (e.g. `us-central1`). */
  vertexLocation?: string;
  vertexClientEmail?: string;
  vertexPrivateKey?: string;
  accessKeyId?: string;
  secretAccessKey?: string;
  /** Custom provider connection display name; for `custom`, used to generate the provider id (`slugifyCustomProviderLabel`). */
  customProviderLabel?: string;
}

export interface RemoveModelRequest {
  ref: ModelRef;
}

export interface DisconnectProviderRequest {
  providerId: string;
}

export interface BeginChatGptOAuthRequest {
  providerId?: string;
  promptConsent?: boolean;
  /** Whether the host should open the authorization URL in the local OS browser (defaults to true; HTTP Web Host clients set false and open it client-side). */
  openBrowser?: boolean;
}

export interface BeginChatGptOAuthResponse {
  sessionId: string;
  authorizationUrl: string;
}

export interface CompleteChatGptOAuthRequest {
  sessionId: string;
}

export type CompleteChatGptOAuthResponse =
  | {
      phase: "connected";
      email?: string;
      modelCount: number;
      snapshot: DesktopSnapshot;
    }
  | {
      phase: "error";
      message: string;
      code?: string;
    };

export interface CancelChatGptOAuthRequest {
  sessionId: string;
}

export interface OpenExternalUrlRequest {
  url: string;
}

export interface LinkPreviewRequest {
  url: string;
}

export interface LinkPreviewDocument {
  url: string;
  finalUrl: string;
  headHtml: string;
}

export interface DesktopMcpCapabilityToggles {
  tools: boolean;
  resources: boolean;
  prompts: boolean;
}

export type DesktopMcpTransportType = "stdio" | "http";

export type DesktopMcpScope = "user" | "workspace";

export interface AddMcpServerRequest {
  name: string;
  scope: DesktopMcpScope;
  transportType: DesktopMcpTransportType;
  endpoint: string;
  metadata?: string;
  capabilities?: Partial<DesktopMcpCapabilityToggles>;
}

export interface DeleteMcpServerRequest {
  name: string;
  scope: DesktopMcpScope;
}

export type DesktopHookScope = "user" | "workspace";

export type DesktopHookEventName =
  | "sessionStart"
  | "sessionEnd"
  | "submitPrompt"
  | "preToolUse"
  | "postToolUse"
  | "subagentStart"
  | "subagentEnd";

export interface SaveHookEntryRequest {
  scope: DesktopHookScope;
  event: DesktopHookEventName;
  command: string;
  timeout?: number;
  failClosed?: boolean;
  matcher?: string;
}

export interface DeleteHookEntryRequest {
  scope: DesktopHookScope;
  event: DesktopHookEventName;
  index: number;
}

export interface DesktopHookListItem {
  id: string;
  scope: DesktopHookScope;
  event: DesktopHookEventName;
  index: number;
  command: string;
  configPath: string;
  timeout?: number;
  failClosed?: boolean;
  matcher?: string;
}

export interface ImportExtensionRequest {
  archiveBase64: string;
  fileName?: string;
}

export interface InstallBuiltInExtensionRequest {
  id: string;
}

export type DesktopMarketplaceReviewStatus = "unverified" | "verified" | "revoked";

export type DesktopMarketplaceSourceKind = "local" | "git" | "http-index";

export interface DesktopMarketplaceSource {
  id: string;
  name: string;
  displayName: string;
  kind: DesktopMarketplaceSourceKind;
  locator: string;
  ref?: string;
  /** built-in / personal: shipped with the app, not user-added. */
  internal: boolean;
}

/** A marketplace catalog row: registry entry fields plus install state. */
export interface DesktopMarketplaceCatalogEntry {
  /** Composite identity: `<sourceId>/<name>`. */
  id: string;
  sourceId: string;
  sourceName: string;
  name: string;
  displayName: string;
  description: string;
  version: string;
  author?: DesktopExtensionAuthor;
  category?: string;
  keywords?: string[];
  homepage?: string;
  featured?: boolean;
  reviewStatus: DesktopMarketplaceReviewStatus;
  /** Artifact delivery: registry-relative local path or pinned npm package. */
  artifactKind: "local" | "npm";
  /** Renderable icon: data URL (local/git registries) or https URL (index direct-links). */
  iconUrl?: string;
  supportedHosts: DesktopExtensionHostKind[];
  authorizations?: DesktopExtensionAuthorization[];
  automationTriggers?: DesktopExtensionAutomationTrigger[];
  activationEvents?: string[];
  requestedCapabilities?: string[];
  desktopCss?: DesktopExtensionDesktopCssEntry[];
  desktopSettingsPage?: DesktopExtensionDesktopSettingsPage;
  desktopViews?: DesktopExtensionDesktopView[];
  desktopTabs?: DesktopExtensionDesktopTab[];
  desktopLinkHandlers?: DesktopExtensionLinkHandler[];
  cliHooks?: DesktopExtensionCliUiHookEntry[];
  instructionContributions?: DesktopExtensionInstructionContributionSummary;
  installed: boolean;
  enabled?: boolean;
  installedVersion?: string;
  updateAvailable: boolean;
}

export interface AddMarketplaceSourceRequest {
  locator: string;
  ref?: string;
}

export interface RemoveMarketplaceSourceRequest {
  name: string;
}

export interface InstallMarketplaceExtensionRequest {
  name: string;
  marketplace?: string;
  reviewAcknowledged?: boolean;
}

export interface UpdateExtensionRequest {
  id: string;
  reviewAcknowledged?: boolean;
}

/** Review gate for unverified / revoked entries: the UI confirms, then retries with reviewAcknowledged. */
export interface DesktopMarketplaceReviewRequired {
  status: "review-required";
  extensionId: string;
  reviewStatus: DesktopMarketplaceReviewStatus;
}

export type DesktopMarketplaceInstallResult =
  | { status: "installed" }
  | DesktopMarketplaceReviewRequired;

export type DesktopMarketplaceUpdateResult =
  | { status: "updated" }
  | { status: "up-to-date" }
  | DesktopMarketplaceReviewRequired;

/** Command results carrying the updated snapshot (host-side command layer). */
export interface MarketplaceSourceCommandResult {
  snapshot: DesktopSnapshot;
  /** add: the new source id (the view switches to its tab). */
  sourceId?: string;
}

export type MarketplaceInstallCommandResult =
  | { status: "installed"; snapshot: DesktopSnapshot }
  | DesktopMarketplaceReviewRequired;

export type MarketplaceUpdateCommandResult =
  | { status: "updated"; snapshot: DesktopSnapshot }
  | { status: "up-to-date" }
  | DesktopMarketplaceReviewRequired;

export interface DeleteExtensionRequest {
  id: string;
}

export interface SetExtensionEnabledRequest {
  id: string;
  enabled: boolean;
}

export interface InvokeExtensionActionRequest {
  id: string;
  actionId: string;
  params?: unknown;
}

export type DesktopExtensionSettingValue = string | boolean | number | null;

export interface UpdateExtensionSettingsRequest {
  id: string;
  values: Record<string, DesktopExtensionSettingValue>;
}

export interface DesktopExtensionDesktopCssEntry {
  path: string;
  media?: string;
}

export interface DesktopExtensionDesktopSettingsPage {
  title?: string;
}

export type DesktopExtensionDesktopViewChrome = "default" | "close-only" | "none";

export type DesktopExtensionDesktopTabScope = "window-shared" | "workspace" | "session";

export type DesktopExtensionDesktopTabIcon =
  | { type: "spirit"; name: string }
  | { type: "file"; path: string; monochrome?: boolean };

export type DesktopExtensionDesktopTabRuntimeIcon =
  | DesktopExtensionDesktopTabIcon
  | { type: "image"; dataUrl: string; monochrome?: boolean };

export interface DesktopExtensionViewRequest {
  extensionId: string;
  viewId: string;
  requestId: string;
  method: string;
  params?: unknown;
}
export interface DesktopExtensionOpenLinkRequest {
  url: string;
  sourceTabId?: string;
}
export interface DesktopExtensionLinkHandler {
  id: string;
  origins: string[];
  tab: string;
}

export interface DesktopExtensionDesktopTab {
  id: string;
  name: string;
  path: string;
  icon: DesktopExtensionDesktopTabIcon;
  defaultScope: DesktopExtensionDesktopTabScope;
  authorization?: string;
}

export type DesktopWorkspaceBuiltInToolTabKind = "files" | "terminal" | "git" | "task";

export type DesktopWorkspaceExtensionToolTabScope =
  | { kind: "window-shared" }
  | { kind: "workspace"; workspaceRoot: string }
  | { kind: "session"; sessionKey: string };

interface DesktopWorkspaceToolTabBase {
  id: string;
  tabTitle?: string;
  tabDirty?: boolean;
}

export interface DesktopWorkspaceBuiltInToolTab extends DesktopWorkspaceToolTabBase {
  kind: "built-in";
  builtInKind: DesktopWorkspaceBuiltInToolTabKind;
  filesWorkspacePath?: string;
  filesViewMode?: "edit" | "preview";
  taskKey?: string;
  pinnedTitle?: boolean;
}

export interface DesktopWorkspaceExtensionToolTab extends DesktopWorkspaceToolTabBase {
  kind: "extension";
  extensionId: string;
  contributionId: string;
  instanceId: string;
  channelId: string;
  scope: DesktopWorkspaceExtensionToolTabScope;
  initialParams?: unknown;
  navigationRevision?: number;
  icon?: DesktopExtensionDesktopTabRuntimeIcon;
}

export type DesktopWorkspaceToolTab =
  | DesktopWorkspaceBuiltInToolTab
  | DesktopWorkspaceExtensionToolTab;

export type DesktopExtensionTabOpenScope =
  | { kind: "window-shared" }
  | { kind: "workspace"; workspaceRoot?: string }
  | { kind: "session"; sessionKey?: string };

export interface DesktopExtensionTabOpenRequest {
  preferInstanceId?: string;
  contributionId: string;
  scope?: DesktopExtensionTabOpenScope;
  initialParams?: unknown;
  reuse: "new" | "context" | "vacant";
  windowId?: string;
  /** Select the tab in its window. Defaults to true; false opens it in the background. */
  activate?: boolean;
}

export interface DesktopExtensionTabChromePatch {
  title?: string;
  icon?: DesktopExtensionDesktopTabRuntimeIcon;
  dirty?: boolean;
  /** Updates persisted initialParams without bumping navigationRevision; null clears it. */
  params?: unknown;
}

export interface DesktopExtensionTabEvent {
  windowId: string;
  extensionId: string;
  contributionId: string;
  instanceId: string;
  channelId: string;
  event: string;
  params?: unknown;
}

export interface DesktopExtensionWebViewBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface DesktopExtensionWebViewCaptureRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type DesktopExtensionWebViewNavigationPolicy = "in-place" | "same-origin";

export interface DesktopExtensionWebViewState {
  viewId: string;
  url: string;
  title: string;
  isLoading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  error?: string;
}

export type DesktopExtensionWebViewEvent =
  | {
      windowId: string;
      extensionId: string;
      contributionId: string;
      instanceId: string;
      channelId: string;
      kind?: "state";
      state: DesktopExtensionWebViewState;
    }
  | {
      windowId: string;
      extensionId: string;
      contributionId: string;
      instanceId: string;
      channelId: string;
      kind: "new-window";
      viewId: string;
      url: string;
    }
  | {
      windowId: string;
      extensionId: string;
      contributionId: string;
      instanceId: string;
      channelId: string;
      kind: "devtools-toggle";
      viewId: string;
    }
  | {
      windowId: string;
      extensionId: string;
      contributionId: string;
      instanceId: string;
      channelId: string;
      /** An extension debugger session started or ended on the view. */
      kind: "automation";
      viewId: string;
      automated: boolean;
    };

export type DesktopExtensionWebViewRequest =
  | {
      operation: "create";
      extensionId: string;
      contributionId: string;
      instanceId: string;
      url: string;
      partition?: string;
      navigationPolicy?: DesktopExtensionWebViewNavigationPolicy;
    }
  | {
      operation: "attach";
      viewId: string;
      guestWebContentsId: number;
    }
  | { operation: "navigate"; viewId: string; url: string }
  | { operation: "goBack"; viewId: string }
  | { operation: "goForward"; viewId: string }
  | { operation: "reload"; viewId: string }
  | { operation: "getState"; viewId: string }
  | { operation: "capture"; viewId: string; rect?: DesktopExtensionWebViewCaptureRect }
  | { operation: "executeScript"; viewId: string; code: string }
  | { operation: "insertCss"; viewId: string; css: string }
  | { operation: "removeCss"; viewId: string; cssKey: string }
  | { operation: "attachDevTools"; viewId: string; devtoolsGuestWebContentsId: number }
  | { operation: "closeDevTools"; viewId: string }
  | { operation: "destroy"; viewId: string };

export interface DesktopWorkspaceToolsSnapshot {
  windowId: string;
  tabs: DesktopWorkspaceToolTab[];
  activeTabId: string;
  restoreReady: boolean;
  revision: number;
  /** Set on the update from a host-side open or focus that selected a tab, to show the panel. */
  reveal?: true;
}

export interface DesktopExtensionDesktopView {
  id: string;
  path: string;
  title?: string;
  width?: number;
  height?: number;
  chrome?: DesktopExtensionDesktopViewChrome;
}

export interface DesktopExtensionCliUiHookTokens {
  foreground?: string;
  border?: string;
  accent?: string;
}

export interface DesktopExtensionCliUiHookEntry {
  slot: string;
  variant?: string;
  tokens?: DesktopExtensionCliUiHookTokens;
  prefix?: string;
  suffix?: string;
}

export type DesktopExtensionSettingType = "string" | "boolean" | "number" | "select";

export interface DesktopExtensionSettingOption {
  value: string;
  label: string;
  description?: string;
}

export interface DesktopExtensionSettingDefinition {
  key: string;
  type: DesktopExtensionSettingType;
  title: string;
  description?: string;
  placeholder?: string;
  required?: boolean;
  defaultValue?: string | boolean | number;
  options?: DesktopExtensionSettingOption[];
}

export type DesktopExtensionHostKind = "cli" | "desktop";

export interface DesktopExtensionInstructionContributionSummary {
  mcp?: Array<{ name: string; displayName: string; transport: "stdio" | "http" | "extension" }>;
  hooks?: Array<{ event: string; displayName: string }>;
  skills?: Array<{ name: string; displayName: string; summary: string }>;
  rules?: { displayName: string; summary: string };
}

export interface DesktopExtensionAuthor {
  name: string;
  email?: string;
  url?: string;
}

export interface DesktopExtensionAutomationTrigger {
  kind: string;
  extensionId: string;
  contributionId: string;
  name: string;
  description: string;
  icon: DesktopExtensionDesktopTabRuntimeIcon;
  configuration: "menu" | "none";
  inputSchema: JsonObject;
  authorization?: { id: string; action: string; configured?: boolean };
}

export interface DesktopExtensionAuthorization {
  id: string;
  displayName: string;
  action: string;
  configured?: boolean;
}

export interface DesktopExtensionListItem {
  id: string;
  displayName: string;
  icon?: string;
  version: string;
  enabled: boolean;
  description?: string;
  author?: DesktopExtensionAuthor;
  main?: string;
  supportedHosts: DesktopExtensionHostKind[];
  authorizations?: DesktopExtensionAuthorization[];
  automationTriggers?: DesktopExtensionAutomationTrigger[];
  activationEvents?: string[];
  requestedCapabilities?: string[];
  desktopCss?: DesktopExtensionDesktopCssEntry[];
  desktopSettingsPage?: DesktopExtensionDesktopSettingsPage;
  desktopViews?: DesktopExtensionDesktopView[];
  desktopTabs?: DesktopExtensionDesktopTab[];
  desktopLinkHandlers?: DesktopExtensionLinkHandler[];
  cliHooks?: DesktopExtensionCliUiHookEntry[];
  instructionContributions?: DesktopExtensionInstructionContributionSummary;
  settingsSchema?: DesktopExtensionSettingDefinition[];
  settingsValues?: Record<string, DesktopExtensionSettingValue>;
  archiveFileName?: string;
  installSource?: "built-in" | "archive" | "marketplace";
  installed?: boolean;
  installedAtUnixMs?: number;
}

export interface DesktopMcpServerInspection {
  name: string;
  displayName: string;
  /** The server's advertised `serverInfo.title`, when known. */
  serverTitle?: string;
  supportsTools: boolean;
  supportsResources: boolean;
  supportsPrompts: boolean;
  toolsCount: number;
  resourcesCount: number;
  promptsCount: number;
}

export interface DesktopMcpServerListItem {
  name: string;
  enabled: boolean;
  scope: DesktopMcpScope;
}

export type DesktopSkillRootKind = "workspaceSpirit" | "workspaceAgents" | "user" | "userAgents";

/** Create `skills/<name>/SKILL.md`; `rootKind` selects the user, product workspace, or `.agents` directory. */
export interface CreateSkillRequest {
  name: string;
  rootKind: DesktopSkillRootKind;
  /** Frontmatter `description`: an overview for the model to decide when to enable this Skill. */
  summary: string;
  /** SKILL.md body (after the frontmatter); required. */
  content: string;
}

export interface DeleteSkillRequest {
  name: string;
  rootKind: DesktopSkillRootKind;
}

export interface SubmitSkillSlashRequest {
  skillName: string;
  rawText: string;
  extraNote?: string;
}

export type GitChipAction = "commit" | "push" | "merge";

export interface SubmitGitChipRequest {
  action: GitChipAction;
  extraNote?: string;
}

/** Create a Markdown rule file in a fixed rule slot; the root directory is determined by `rootKind`. */
export interface CreateRuleRequest {
  rootKind: DesktopSkillRootKind;
  /** Body seed to write; required. */
  description: string;
}

export interface DeleteRuleRequest {
  id: string;
}

export interface RewindAndSubmitMessageRequest {
  messageId: number;
  text: string;
  localFilePaths?: string[];
  /** Host-only chip navigation sidecar; never forwarded to the agent. */
  chipNavigateMeta?: ComposerChipNavigateMeta[];
}

export interface ForkSessionRequest {
  messageId: number;
  /** Visible list index; disambiguates duplicate `messageId`s in the timeline. */
  listIndex?: number;
}

export interface SubmitUserTurnRequest {
  text: string;
  localFilePaths?: string[];
  referencedWorkspaceFilePaths?: string[];
  skillChipAliases?: string[];
  /** Host-only chip navigation sidecar; never forwarded to the agent. */
  chipNavigateMeta?: ComposerChipNavigateMeta[];
  /** Target a loaded split pane session without switching sidebar foreground. */
  sessionId?: string;
}

export interface PollRequest {
  /** Project poll snapshot for this session without switching host foreground. */
  sessionId?: string;
}

export interface AbortConversationRequest {
  /** Abort a loaded split pane session without switching sidebar foreground. */
  sessionId?: string;
}

export interface ReplyPendingApprovalRequest {
  requestId?: string;
  decision: DesktopApprovalDecision;
  /** Reply for a loaded split pane session without switching sidebar foreground. */
  sessionId?: string;
}

export interface ReplyPendingQuestionsRequest {
  requestId?: string;
  result: AskQuestionsResult;
  /** Reply for a loaded split pane session without switching sidebar foreground. */
  sessionId?: string;
}

export interface ReplyWorkspaceCapabilityTrustRequest {
  decision: WorkspaceCapabilityTrustDecision;
}

export interface DesktopPendingExtensionUi {
  requestId: string;
  extensionId: string;
  viewId: string;
  params?: unknown;
  title?: string;
  width?: number;
  height?: number;
  chrome?: DesktopExtensionDesktopViewChrome;
}

export interface ResolveExtensionUiRequest {
  requestId: string;
  result: unknown;
}

export type ResolveExtensionUiAssetRequest =
  | { kind: "view"; extensionId: string; id: string }
  | { kind: "tab"; extensionId: string; id: string }
  | { kind: "icon"; extensionId: string; path: string };

export interface ResolvedExtensionUiAsset {
  filePath: string;
  extensionRoot: string;
}

export type RequestExtensionUiGrantRequest =
  | {
      kind: "view" | "tab";
      extensionId: string;
      contributionId: string;
      instanceId: string;
      channelId?: string;
    }
  | {
      kind: "tab-icon";
      extensionId: string;
      iconPath: string;
    };

export interface RequestExtensionUiGrantResponse {
  url: string;
}

export interface DesktopExtensionMessageBoxPayload {
  title: string;
  message: string;
  detail?: string;
  buttons?: string[];
  cancelId?: number;
  defaultId?: number;
  noLink?: boolean;
  type?: "none" | "info" | "error" | "question" | "warning";
}

export interface DesktopPendingExtensionHostRequest {
  requestId: string;
  kind: "showMessageBox" | "openExternal";
  extensionId?: string;
  messageBox?: DesktopExtensionMessageBoxPayload;
  url?: string;
}

export interface ReplyExtensionHostRequest {
  requestId: string;
  ok?: boolean;
  result?: unknown;
  error?: string;
}

export interface BeginSplitPaneSessionRequest {
  paneId: string;
  /** When true, only create the in-memory bundle; caller batches snapshot via syncSplitPaneSessions. */
  deferSnapshot?: boolean;
}

export interface BeginSplitPaneSessionResponse {
  sessionId: string;
  snapshot?: DesktopSnapshot;
}

export interface BeginSideChatPaneSessionRequest {
  paneId: string;
}

export interface BeginSideChatPaneSessionResponse {
  sessionId: string;
}

export interface ForkSessionIntoSideChatRequest {
  sourceSessionId: string;
  targetPaneId: string;
  messageId: number;
  listIndex?: number;
}

export interface SetVisiblePaneSessionsRequest {
  sessionIds: string[];
}

export interface CloseSplitPaneSessionRequest {
  sessionId: string;
}

export interface FocusPaneSessionRequest {
  sessionId: string;
}

export interface SyncSplitPaneSessionsRequest {
  sessionIds: string[];
  focusSessionId?: string;
}

export interface SwitchPaneWorkspaceRequest {
  sessionId: string;
  workspaceRoot?: string;
  workspaceBinding: DesktopWorkspaceBinding;
}

export interface SwitchPaneModelRequest {
  sessionId: string;
  modelRef: ModelRef;
}

export interface SetPanePendingGitBranchRequest {
  sessionId: string;
  branch: string;
}

export interface SetPaneWorkLocationRequest {
  sessionId: string;
  workLocation: WorkLocationKind;
}

export interface CheckoutPaneGitBranchRequest {
  sessionId: string;
  branch: string;
  discardLocalChanges?: boolean;
}

export interface PaneSessionSlice {
  conversation: ConversationSnapshot;
  activeSession?: ActiveSessionSnapshot;
  isForegroundActive: boolean;
  workspaceRoot?: string;
  workspaceBinding?: DesktopWorkspaceBinding;
  git?: DesktopGitSnapshot;
  activeModel?: ModelRef;
}

export interface QueuedUserTurnRequest {
  queueId: string;
}

export interface DesktopSkillListItem {
  id: string;
  name: string;
  description: string;
  shortLabel: string;
  rootKind: DesktopSkillRootKind;
  enabled: boolean;
  /** Absolute SKILL.md path used to open the source file from composer chips. */
  path: string;
}

export interface DesktopExtensionSkillSlashItem {
  id: string;
  name: string;
  description: string;
  path: string;
}

export interface DesktopRuleListItem {
  id: string;
  shortLabel: string;
  rootKind: DesktopSkillRootKind;
  enabled: boolean;
  previewExcerpt?: string;
}

/** A session shown in the foreground or in a split pane. */
export interface ActiveSessionSnapshot {
  sessionId: string;
  displayName: string;
  kind?: "stored" | "ephemeral";
  readOnly?: boolean;
  /** True until the first user turn is submitted; a draft is not in the session list. */
  draft?: boolean;
  /** True for a side chat, which belongs to its split pane and is never listed. */
  sideChat?: boolean;
  /** Split pane the session was created for: a pane's draft, or its side chat. */
  paneId?: string;
}

export interface SessionListItem {
  /** Session ID; an `ephemeral://` ID for in-memory debug sessions. */
  sessionId: string;
  displayName: string;
  modifiedAtUnixMs: number;
  workspaceRoot: string;
  gitBranch?: string;
  /** Unix ms when the session was pinned; absent when the session is not pinned. */
  pinnedAtUnixMs?: number;
  kind?: "stored" | "ephemeral";
  readOnly?: boolean;
  /** Absolute path of the session's transcript.jsonl; empty for in-memory debug sessions. */
  transcriptPath: string;
  /** Agent turn in progress for this session (in-memory registry). */
  isBusy?: boolean;
  /** Waiting for approval or askQuestions; still counts as busy for host polling. */
  isBlocked?: boolean;
  /** Currently focused session in the desktop host. */
  isActive?: boolean;
}

export interface DesktopWorkspaceListItem {
  path: string;
  label: string;
}

/** Workspace file tree child node (the path relative to the workspace root is assembled by the frontend from `name` and the parent path). */
export type WorkspaceExplorerEntryKind = "file" | "dir";

export interface WorkspaceExplorerEntry {
  name: string;
  kind: WorkspaceExplorerEntryKind;
  /** True when ignored by Git / exclude rules; absent or false renders with normal color. */
  ignored?: boolean;
}

export interface WorkspaceExplorerListResult {
  entries: WorkspaceExplorerEntry[];
}

export interface QueryWorkspaceFileReferenceSuggestionsRequest {
  input: string;
  cursorChars: number;
}

export type WorkspaceFileReferenceSuggestionsResponse =
  WorkspaceFileReferenceSuggestionsResult | null;

export interface WorkspaceFileReferenceIndexSnapshot {
  ready: boolean;
  files: string[];
}

/** Workspace text file content read by the host as UTF-8 (sidebar editor etc.). */
export interface WorkspaceReadTextFileResult {
  text: string;
  /** Binary file: no editable text is returned; the UI shows a placeholder hint. */
  binary?: true;
  /** Image verified by magic bytes: the UI shows a preview; it does not enter Monaco. */
  image?: { mimeType: string };
}

/** readWorkspaceTextFile options; with optional, a missing file returns empty text instead of throwing. */
export interface ReadWorkspaceTextFileOptions {
  optional?: boolean;
}

export interface WriteWorkspaceTextFileRequest {
  relativePath: string;
  text: string;
}

export type WorkspaceContentSearchRequest = {
  query: string;
  caseSensitive?: boolean;
  wholeWord?: boolean;
  isRegexp?: boolean;
};

export type WorkspaceContentSearchSubmatch = {
  start: number;
  end: number;
};

export type WorkspaceContentSearchMatch = {
  relativePath: string;
  lineNumber: number;
  lineText: string;
  submatches: WorkspaceContentSearchSubmatch[];
};

export type WorkspaceContentSearchResult = {
  matches: WorkspaceContentSearchMatch[];
  truncated?: boolean;
};

export type CodeCompletionKind = "insert" | "replace" | "delete";

export interface CodeCompletionOperationSnapshot {
  kind: CodeCompletionKind;
  startLine: number;
  startColumn: number;
  endLine: number;
  endColumn: number;
  text?: string;
}

export interface CodeCompletionResponse {
  operations: CodeCompletionOperationSnapshot[];
}

export interface RequestCodeCompletionRequest {
  relativePath: string;
  languageId: string;
  documentText: string;
  cursorLine: number;
  cursorColumn: number;
}

export interface RecordCodeCompletionFileStateRequest {
  relativePath: string;
  baselineText: string;
  currentText: string;
}

export interface HostTextFileStatResult {
  exists: boolean;
  isFile: boolean;
}

export interface WriteHostTextFileRequest {
  absolutePath: string;
  text: string;
}

export interface McpAppReadResourceRequest {
  server: string;
  uri: string;
  sessionId?: string;
}

export type McpAppReadResourceResponse = McpAppResourcePayload;

export interface McpAppCallToolRequest {
  server: string;
  tool: string;
  arguments?: Record<string, unknown>;
  sessionId?: string;
  approved?: boolean;
}

export type McpAppCallToolResponse =
  | {
      status: "ok";
      result: unknown;
    }
  | {
      status: "approval-required";
      server: string;
      tool: string;
      /** Advertised display names (`serverInfo.title`, tool `title`), when known. */
      serverTitle?: string;
      toolTitle?: string;
    };

export interface McpAppUpdateModelContextRequest {
  appId: string;
  server: string;
  toolName?: string;
  text?: string;
  structuredContent?: Record<string, unknown>;
  sessionId?: string;
}

export interface DesktopSnapshot {
  /** Monotonic host revision for sidebar session metadata and activity. */
  sessionListRevision: number;
  /** Cross-origin sandbox proxy URL for mounting interactive MCP Apps (`io.modelcontextprotocol/ui`). */
  mcpAppSandboxUrl?: string;
  workspaceRoot: string;
  /** User home directory; used by the sidebar to separate "no workspace" sessions from project workspace sessions. */
  userHomeDirectory: string;
  workspaceBinding: DesktopWorkspaceBinding;
  availableWorkspaces: DesktopWorkspaceListItem[];
  git: DesktopGitSnapshot;
  /**
   * Monotonic workspace-content invalidation. Bumps when an agent mutates files or when
   * a git working-tree refresh observes a real change; file views and git consumers
   * subscribe here instead of polling on their own.
   */
  workspaceContentInvalidation?: WorkspaceContentInvalidation;
  dreams: DesktopDreamSnapshot;
  runtimeReady: boolean;
  runtimeError?: string;
  config: DesktopConfigSnapshot;
  remoteControl: DesktopWebHostSnapshot;
  rules: DiscoverySummary;
  skills: DiscoverySummary;
  /** Existing rules shown on the settings page. */
  rulesList: DesktopRuleListItem[];
  /** Skills available to the settings page and composer slash suggestions. */
  skillsList: DesktopSkillListItem[];
  /** Extension-contributed skills for slash activation; omitted from settings lists. */
  extensionSkills: DesktopExtensionSkillSlashItem[];
  extensionsList: DesktopExtensionListItem[];
  /** Configured marketplace sources (built-in, personal, user-added). */
  marketplaceSources: DesktopMarketplaceSource[];
  /** Catalog rows keyed by source id. */
  marketplaceCatalogs: Record<string, DesktopMarketplaceCatalogEntry[]>;
  /** Merged catalog over every source, sorted by the host (the All view's rows). */
  marketplaceCatalogAll: DesktopMarketplaceCatalogEntry[];
  /** Refresh fallback warnings (offline snapshot / stale clone). */
  marketplaceWarnings?: string[];
  extensionCss: DesktopExtensionCssLayer[];
  /** Extension background warmup in progress (does not block session navigation or sending messages). */
  extensionsLoading?: boolean;
  plan: PlanSnapshot;
  mcpStatus: McpStatusSnapshot;
  mcpServers: DesktopMcpServerListItem[];
  hooksList: DesktopHookListItem[];
  lsp: DesktopLspSnapshot;
  codeCompletion: DesktopCodeCompletionSnapshot;
  attribution: DesktopAttributionSnapshot;
  webToolExposure: DesktopWebToolExposureSnapshot;
  conversation: ConversationSnapshot;
  /** Per split-pane session projection keyed by session ID. */
  paneSessions?: Record<string, PaneSessionSlice>;
  /** Foreground session; a new conversation is a draft session with its own ID. */
  activeSession?: ActiveSessionSnapshot;
  /** Active SubAgent viewer overlay; present while renderer has a tool card open in viewer mode. */
  subagentViewer?: SubagentViewerSnapshot;
  automationsList: DesktopAutomationListItem[];
  /** Workspace hooks trust gate; blocks sessionStart workspace hooks until the user decides. */
  pendingWorkspaceCapabilityTrust?: WorkspaceCapabilityTrustRequest;
  pendingExtensionUi?: DesktopPendingExtensionUi;
  pendingExtensionHostRequests?: DesktopPendingExtensionHostRequest[];
}

/** Tail-replacement delta for one conversation message list (foreground or a split-pane projection). */
export interface ConversationMessagesDelta {
  /** Revision the receiver must currently hold for this conversation; guards against missed pushes. */
  baseRevision: number;
  revision: number;
  /** All conversation fields except messages/revision, sent wholesale (small). */
  conversationHead: Omit<ConversationSnapshot, "messages" | "revision">;
  fromIndex: number;
  /** Replacement messages covering [fromIndex, totalCount). */
  tailMessages: ConversationMessageSnapshot[];
  totalCount: number;
}

/**
 * Incremental live update for the Electron push channel: carries the conversation head
 * wholesale plus only the changed message tail, so a streaming push costs O(delta) instead
 * of structured-cloning the entire transcript on every emit. Messages before `fromIndex`
 * are unchanged and keep their object identity on the receiver (renderer memo stays effective).
 */
export interface DesktopConversationDelta {
  kind: "conversation-delta";
  /** Session the foreground delta applies to. */
  sessionId: string;
  /** Foreground conversation delta fields. */
  baseRevision: number;
  revision: number;
  /** All conversation fields except messages/revision, sent wholesale (small). */
  conversationHead: Omit<ConversationSnapshot, "messages" | "revision">;
  fromIndex: number;
  /** Replacement messages covering [fromIndex, totalCount). */
  tailMessages: ConversationMessageSnapshot[];
  totalCount: number;
  /**
   * Changed split-pane projections (keyed by session ID), each applied with the same
   * tail-replacement rules. Panes whose slices did not change are omitted; opening/closing a
   * pane or changing a pane's non-conversation fields forces a full push instead.
   */
  paneDeltas?: Record<string, ConversationMessagesDelta>;
}

/** Push payload on the desktop live-update channel: either a full snapshot or a conversation delta. */
export type DesktopLiveUpdate =
  | { kind: "full"; snapshot: DesktopSnapshot }
  | DesktopConversationDelta;

export type SubagentViewerSessionStatus =
  | "bootstrapping"
  | "running"
  | "completed"
  | "failed"
  | "blocked";

export interface SubagentViewerSnapshot {
  parentToolCallId: string;
  sessionId: string;
  /** Canonical title of the target session, not the continuation prompt. */
  title: string;
  status: SubagentViewerSessionStatus;
  /** Same text as subagent tool card headlineDetail (delegated task). */
  promptText: string;
  messages: ConversationMessageSnapshot[];
  pendingAuxState?: PendingAssistantAux;
}

export interface DesktopExtensionCssLayer {
  extensionId: string;
  extensionName: string;
  sourcePath: string;
  cssText: string;
  media?: string;
}

/**
 * A provider entry as exposed to the renderer: the config `providers[]` shape minus credential
 * channels (`apiKey` / `apiKeyKeyring` / `credentials` never cross the IPC boundary).
 */
export type DesktopProviderConfigEntry = Omit<
  ProviderEntry,
  "apiKey" | "apiKeyEnv" | "apiKeyKeyring" | "credentials"
>;

/**
 * Picker row data for one built-in provider preset (id + fallback display label), delivered by the
 * host snapshot in manifest order so the renderer never value-imports the preset manifest.
 */
export interface DesktopProviderPickerPreset {
  id: string;
  label: string;
  featured?: boolean;
}

export interface DesktopConfigSnapshot {
  /** Provider entries with credential material stripped (never send secrets to the renderer). */
  providers: DesktopProviderConfigEntry[];
  /** Built-in provider preset picker rows (manifest order; the custom connection stays renderer-side). */
  providerPickerPresets: DesktopProviderPickerPreset[];
  models: ModelProfileSnapshot[];
  activeModel: ModelRef;
  imageGenerationModel?: ModelRef;
  videoGenerationModel?: ModelRef;
  secondaryLanguageModel?: ModelRef;
  uiLocale?: string;
  activeApiKeyConfigured: boolean;
  /** Window-level translucent material: Off / Sidebar / All; treated as Sidebar when the field is absent or unknown. */
  translucency?: TranslucencyPreference;
  /** Whether to send system notifications; treated as true when the field is absent. */
  systemNotifications?: boolean;
  /** Whether to show the menu bar / tray status icon; treated as true when the field is absent. */
  trayIcon?: boolean;
  /** Whether first-launch onboarding (OOBE) has completed; treated as false when the field is absent. */
  onboardingCompleted?: boolean;
  /** Run mode: affects host instruction metadata, tool exposure, and agentMode. */
  agentMode: DesktopAgentMode;
  /** Aligned with `spiritDataDir()/model-catalog-cache`; an empty array when there is no cache. */
  modelCatalogHints?: DesktopModelCatalogHint[];
}

export interface DesktopDreamSettingsSnapshot {
  enabled: boolean;
  collectorModel?: ModelRef;
  debugMode: boolean;
}

export type DesktopDreamCollectorState =
  | "disabled"
  | "missing-model"
  | "idle"
  | "running"
  | "backoff"
  | "error";

export interface DesktopDreamCollectorSnapshot {
  state: DesktopDreamCollectorState;
  lastRunAtUnixMs?: number;
  lastSuccessAtUnixMs?: number;
  lastError?: string;
  pendingCount: number;
  processedCount: number;
  backoffUntilUnixMs?: number;
}

export interface DesktopDreamSnapshot {
  settings: DesktopDreamSettingsSnapshot;
  collector: DesktopDreamCollectorSnapshot;
}

export interface DesktopDreamOverviewItem {
  id: string;
  title: string;
  summary: string;
  details?: string;
  tags: string[];
  workspaceRoot: string;
  gitBranch: string;
  updatedAtUnixMs: number;
}

export type DesktopAutomationTriggerMenuItem =
  | {
      action: "submenu";
      id: string;
      label: string;
      description?: string;
      icon?: DesktopExtensionDesktopTabRuntimeIcon;
      disabled?: boolean;
    }
  | {
      action: "select";
      id: string;
      label: string;
      description?: string;
      icon?: DesktopExtensionDesktopTabRuntimeIcon;
      disabled?: boolean;
      config: JsonObject;
    };

export interface DesktopAutomationTriggerMenuPage {
  items: DesktopAutomationTriggerMenuItem[];
  searchPlaceholder?: string;
  hasMore?: boolean;
}

export interface ResolveAutomationTriggerMenuRequest {
  kind: string;
  sessionId: string;
  path: string[];
  query?: string;
  page: number;
}

export interface CancelAutomationTriggerMenuRequest {
  sessionId: string;
}

export interface ValidateAutomationTriggerRequest {
  kind: string;
  config: JsonObject;
}

export interface DesktopAutomationListItem {
  id: string;
  title: string;
  scheduleLabel: string;
  trigger: DesktopAutomationTrigger;
  enabled: boolean;
  triggerError?: string;
  lastRunAtUnixMs?: number;
  updatedAtUnixMs: number;
}

export type {
  DesktopAutomationSchedule,
  DesktopAutomationWeekday,
} from "./lib/automation-schedule.js";
export type { DesktopAutomationTrigger } from "./lib/automation-trigger.js";

export type DesktopTaskMenuItem = TaskMenuItem;

export type DesktopResolveTaskForRunResult =
  | { status: "ok"; task: ResolvedTask; defaultShell: TaskShellDefinition }
  | { status: "notFound" }
  | { status: "unsupported" };

export type DesktopAutomationRunStatus = "running" | "blocked" | "completed" | "failed";

export interface DesktopAutomationRun {
  id: string;
  automationId: string;
  sessionId: string;
  status: DesktopAutomationRunStatus;
  startedAtUnixMs: number;
  triggerEventId?: string;
  completedAtUnixMs?: number;
  error?: string;
}

export interface DesktopAutomationDefinition {
  id: string;
  title: string;
  overview: string;
  trigger: import("./lib/automation-trigger.js").DesktopAutomationTrigger;
  workspaceRoot: string;
  modelRef: ModelRef;
  reasoningEffort?: DesktopModelReasoningEffort;
  effort?: ModelEffortSelection;
  approvalLevel: ApprovalLevel;
  enabled: boolean;
  createdAtUnixMs: number;
  updatedAtUnixMs: number;
  lastFiredAtUnixMs?: number;
  triggerError?: string;
}

export interface DesktopAutomationDetail {
  definition: DesktopAutomationDefinition;
  runs: DesktopAutomationRun[];
}

export interface DesktopCreateAutomationRequest {
  title: string;
  overview: string;
  trigger: import("./lib/automation-trigger.js").DesktopAutomationTrigger;
  workspaceRoot: string;
  modelRef: ModelRef;
  reasoningEffort?: DesktopModelReasoningEffort;
  effort?: ModelEffortSelection;
  approvalLevel: ApprovalLevel;
  enabled?: boolean;
}

export interface DesktopUpdateAutomationRequest {
  title?: string;
  overview?: string;
  trigger?: import("./lib/automation-trigger.js").DesktopAutomationTrigger;
  workspaceRoot?: string;
  modelRef?: ModelRef;
  reasoningEffort?: DesktopModelReasoningEffort;
  effort?: ModelEffortSelection;
  approvalLevel?: ApprovalLevel;
  enabled?: boolean;
}

export type WorkspaceContentInvalidationReason = "agent-file-change" | "git-working-tree";

export interface WorkspaceContentInvalidation {
  revision: number;
  /** Workspace-relative POSIX paths. Empty means "unspecified" (git working-tree refresh). */
  paths: string[];
  reason: WorkspaceContentInvalidationReason;
}

export type { DesktopGitSnapshot } from "./git.js";

export interface GitWorkingTreeChange {
  path: string;
  indexStatus: string;
  worktreeStatus: string;
  code: string;
  previousPath?: string;
}

export interface GitWorkingTreeSnapshot {
  isRepository: boolean;
  changes: GitWorkingTreeChange[];
}

export interface GitCommitRecord {
  oid: string;
  parents: string[];
  subject: string;
  author: string;
  authoredAt: string;
  refs: string[];
}

export interface GitCommitGraphRow {
  commit: GitCommitRecord;
  lane: number;
  laneCount: number;
  passingLanes: number[];
  mergeLanes: number[];
  branchFromLane?: number;
}

export interface GitHistorySnapshot {
  isRepository: boolean;
  commits: GitCommitRecord[];
  rows: GitCommitGraphRow[];
  hasMore: boolean;
  logCommits: GitCommitRecord[];
}

export interface ReadGitHistoryRequest {
  maxCount?: number;
  skip?: number;
  /** When loading the next page, pass the prior `logCommits` to merge and rebuild the graph. */
  existingLogCommits?: GitCommitRecord[];
}

export interface ReadGitCommitMessageRequest {
  oid: string;
}

export interface GitCommitMessageSnapshot {
  isRepository: boolean;
  oid: string;
  subject: string;
  author: string;
  authoredAt: string;
  fullMessage: string;
}

export interface ModelProfileSnapshot {
  /** Provider entry id (`providers[].id` in config.json). */
  providerId: string;
  ref: ModelRef;
  name: string;
  apiBase: string;
  reasoningEffort?: DesktopModelReasoningEffort;
  reasoningMode?: DesktopModelReasoningMode;
  /** Per-model service tier preference; absent means the declared default behavior. */
  serviceTier?: ModelServiceTier;
  /** Declared service tier options (simple list or literal wire map) after inheritance. */
  serviceTiers?: SpiritServiceTiersDeclaration;
  supportedReasoningEfforts?: DesktopModelReasoningEffort[];
  effortSemantics?: EffortSemantics;
  effort?: ModelEffortSelection;
  supportedEfforts?: ModelEffort[];
  defaultEffort?: ModelEffort;
  thinkingCapabilities?: ThinkingCapabilities;
  supportedReasoningModes?: DesktopModelReasoningMode[];
  capabilities?: DesktopModelCapability[];
  /** Transport family; absent means `openai-compatible`. */
  transportKind?: DesktopTransportKind;
  /** User-configured model context length (tokens); takes precedence over catalog resolution. */
  contextLength?: number;
  /** Output token cap declared for the model. */
  outputLimit?: number;
  /** `only` means thinking is always on (no toggle UI). */
  supportsThinkingType?: "only";
  /** The model supports a thinking on/off switch (wire encoding declared by `thinkingSwitch` or the transport default). */
  supportsThinkingSwitch?: boolean;
  thinkingSwitch?: ThinkingSwitchDeclaration;
  /** User thinking on/off state (model-level user state; absent = on). */
  thinkingEnabled?: boolean;
  /** Presence-only capability marker: the model's provider entry declares `providerTools`. */
  hasProviderTools?: boolean;
  /** Declared image API shape name from the provider entry (`imageApi`); feeds generation sub-configs. */
  imageApi?: string;
  /** Declared video API shape name from the provider entry (`videoApi`); feeds generation sub-configs. */
  videoApi?: string;
  /** Host snapshot: whether this model's provider entry has credentials in the system keychain (excludes environment variables). */
  keyConfigured?: boolean;
}

export interface DiscoverySummary {
  discovered: number;
  enabled: number;
}

export interface PlanSnapshot {
  path: string;
  exists: boolean;
  content?: string;
  modifiedAtUnixMs?: number;
}

export interface McpStatusSnapshot {
  revision: number;
  state: "idle" | "loading" | "ready" | "error";
  configuredServers: number;
  loadedServers: number;
  cachedTools: number;
  lastError?: string;
}

export type DesktopTodoStatus = "pending" | "in_progress" | "completed";

export interface DesktopTodoItem {
  id: string;
  title: string;
  status: DesktopTodoStatus;
  createdAtUnixMs: number;
  updatedAtUnixMs: number;
  completedAtUnixMs?: number;
}

export interface ConversationTodoSnapshot {
  items: DesktopTodoItem[];
  clearingUntilUnixMs?: number;
}

export interface ConversationContextUsageSnapshot {
  inputTokens: number;
  contextLength: number;
  percent: number;
}

export interface ConversationSnapshot {
  /** Monotonic per session bundle; bumps on rewind restore so stale poll snapshots are ignored. */
  revision: number;
  messages: ConversationMessageSnapshot[];
  loopEnabled: boolean;
  approvalLevel: ApprovalLevel;
  pendingUserTurn?: string;
  pendingImagePaths: string[];
  pendingMcpResources: PendingMcpResource[];
  pendingAuxState?: PendingAssistantAux;
  pendingToolApproval?: PendingToolApprovalSnapshot;
  pendingQuestions?: PendingQuestionsSnapshot;
  isBusy: boolean;
  rewindWarnings?: FileRewindWarning[];
  todos?: ConversationTodoSnapshot;
  contextUsage?: ConversationContextUsageSnapshot;
  /** Latest real upstream input usage for conditional service tiers; independent of contextLength. */
  lastInputTokens?: number;
}

export interface ConversationLocalFileAttachmentSnapshot {
  path: string;
  name: string;
  isImage: boolean;
}

export interface ConversationMessageSnapshot {
  id: number;
  role: "user" | "assistant";
  content: string;
  localFileAttachments?: ConversationLocalFileAttachmentSnapshot[];
  /** Host-only chip navigation sidecar aligned to navigable chips in document order. */
  chipNavigateMeta?: ComposerChipNavigateMeta[];
  tool?: ToolBlockSnapshot;
  aux?: MessageAuxSnapshot;
  pending: boolean;
  canRewind?: boolean;
  canContinue?: boolean;
  /** UI-only projection for unsent queued user turns (not in message timeline). */
  queued?: boolean;
  queueId?: string;
}

export interface MessageRewindDraftState {
  messageId: number;
  /** List index in the visible conversation; disambiguates duplicate `messageId`s in the timeline. */
  listIndex: number;
  segments: RichSegment[];
  localFileAttachments: ComposerLocalFileAttachmentView[];
}

export interface MessageRewindResult {
  restored: number;
  skipped: number;
  warnings: FileRewindWarning[];
}

export interface FileRewindWarning {
  changeId?: string;
  path: string;
  action: "create_file" | "edit_file" | "delete_file";
  message: string;
}

export interface ToolBlockSnapshot {
  delay?: ToolExecutionHostUi["delay"];
  toolCallId?: string;
  backgroundTask?: BackgroundTaskRecord;
  backgroundTaskOutput?: BackgroundTaskOutputPreview;
  taskNotification?: {
    eventId: string;
    origin: "background-task";
    restored: boolean;
    outputError?: string;
  };
  toolName: string;
  /**
   * Outer `execute` call that issued this tool call from its Code Mode script. Fixed when the row
   * is created; the row renders inside that execute group instead of the top-level stream.
   */
  parentToolCallId?: string;
  phase: "preview" | "pending-approval" | "running" | "succeeded" | "failed";
  headline: string;
  /** Muted secondary line shown after headline (e.g. shell command, grep query). */
  headlineDetail?: string;
  /** create_file / create_plan / edit_file / delete_file: line +/- counts on tool card headline. */
  editLineDelta?: { added: number; removed: number };
  /** delete_file: the full text frozen before deletion, for the expanded Diff (the file no longer exists on disk after completion). */
  deleteFileBaselineText?: string;
  /** Completed file-type tool: the full request JSON for Diff. Phase-stable counterpart of argsExcerpt (the pending-approval block carries the approval-shaped request, which lacks the raw content). */
  fileToolDiffArgumentsJson?: string;
  /** apply_patch: the exact before/after pair computed by the executor atomically with the write. */
  fileChangeDiff?: ToolExecutionFileChangeDiff;
  /** todo_write: the session TODOs before execution, for incremental detail recomputation and language switching. */
  todoWriteBeforeTodos?: Array<{ title: string; status: DesktopTodoStatus }>;
  detailLines: string[];
  argsExcerpt?: string;
  outputExcerpt?: string;
  imagePaths?: string[];
  videoPaths?: string[];
  /** Error/warning summary from the LSP auto-check after a write-file tool (for the tool card badge and hover). */
  lspWriteDiagnostics?: LspWriteDiagnosticsUi;
  /** Declared provider tool UI restriction: forbid expanding the call details. */
  suppressExpand?: boolean;
  /** Declared provider tool entry label carried via `hostUi.providerTool`; the card renders the MCP-style Calling/Called line with it. */
  providerToolLabel?: string;
  /** Interactive MCP App (`io.modelcontextprotocol/ui`) metadata and result payload for inline/PiP/fullscreen rendering. */
  mcpApp?: ToolExecutionMcpAppUi;
}

export interface TurnErrorDetailSnapshot {
  code?: string;
  status?: number;
  param?: string;
  requestId?: string;
  providerId?: string;
}

export interface MessageAuxSnapshot {
  thinking?: string;
  compaction?: string;
  /** Loop finish_task: no tool card; show a gray note line below the assistant body */
  finishTaskNotice?: string;
  /** Turn-level LLM/transport failure: show the error copy as a card instead of normal Agent body text */
  turnError?: boolean;
  /** Structured upstream error metadata for localized error cards and recovery actions */
  turnErrorDetail?: TurnErrorDetailSnapshot;
  /** Retryable errors such as 429: show a Loading ring and retry progress (attempt/maxAttempts) */
  turnErrorRetry?: {
    attempt: number;
    maxAttempts: number;
  };
}

export interface PendingToolApprovalSnapshot {
  requestId?: string;
  toolName: string;
  prompt: string;
  /** Shell approvals render the command as a syntax-highlighted block instead of the plain prompt. */
  shellCommand?: string;
  /** MCP tool_call approvals render the arguments as a Shiki JSON block instead of the plain prompt. */
  mcpToolCallArgumentsJson?: string;
  /** File-change approvals render diff preview frames instead of the plain prompt. */
  fileDiffPreviews?: FileDiffPreviewPayload[];
  /** Out-of-workspace read approvals render a line-numbered content frame instead of the plain prompt. */
  fileContentPreview?: FileContentPreviewPayload;
  /** Hook-gated approvals surface the hook's message as its own row above the content. */
  hookMessage?: string;
  /** Automation approvals carry the configured run approval level for the note line below the body. */
  automationApprovalLevel?: ApprovalLevel;
  rememberTarget?: PermissionMemoryTarget;
  subagentSessionId?: string;
  autoReviewBlockReason?: string;
}

export interface FileDiffPreviewPayload {
  relativePath: string;
  languageId: string;
  original: string;
  modified: string;
  /** Defaults to expanded; delete frames start collapsed. */
  defaultOpen?: boolean;
}

export interface FileContentPreviewPayload {
  relativePath: string;
  languageId: string;
  content: string;
  /** Directory listings (ls) render a folder icon instead of a file icon. */
  directory?: boolean;
  /** Defaults to expanded. */
  defaultOpen?: boolean;
}

export type DesktopApprovalDecision =
  | { kind: "allow"; remember?: "session" | "config" }
  | { kind: "deny"; resultText?: string }
  | { kind: "guidance"; userMessage: string; resultText?: string };

export interface PendingQuestionsSnapshot {
  requestId?: string;
  toolCallId: string;
  toolName: string;
  request: AskQuestionsRequest;
}

export interface PendingAssistantAux {
  kind: "thinking" | "compacting";
  statusText: string;
  detailText?: string;
}

export interface PendingMcpResource {
  server: string;
  displayName: string;
  uri: string;
  mimeType?: string;
  readAtUnixMs: number;
  content: string;
}

export interface AskQuestionsRequest {
  title?: string;
  questions: AskQuestionsQuestionSpec[];
}

export interface AskQuestionsQuestionSpec {
  id: string;
  title: string;
  allowMultiple: boolean;
  options: AskQuestionsOptionSpec[];
}

export interface AskQuestionsOptionSpec {
  id: string;
  label: string;
  summary?: string;
}

export interface AskQuestionsAnswer {
  questionId: string;
  selectedOptionIds: string[];
  customText?: string;
}

export interface AskQuestionsResult {
  status: "answered" | "skipped";
  answers?: AskQuestionsAnswer[];
}

export interface DesktopWebHostSnapshot {
  config: DesktopWebHostConfigSnapshot;
  status: DesktopWebHostStatusSnapshot;
  policy: DesktopWebHostPolicySnapshot;
  devices: DesktopWebHostDeviceSnapshot[];
  pendingPairing?: Omit<RemoteControlPendingPairing, "tokenHash"> | undefined;
}

export interface DesktopWebHostDeviceSnapshot {
  id: string;
  name: string;
  customName?: boolean;
  createdAt: string;
  lastConnectedAt?: string;
  lastUserAgent?: string;
  lastIp?: string;
  status: "online" | "offline";
}

export interface DesktopWebHostConfigSnapshot {
  enabled: boolean;
  host: string;
  port: number;
  hasCompletedPairing: boolean;
}

export interface DesktopWebHostStatusSnapshot {
  state: "disabled" | "stopped" | "starting" | "running" | "error";
  host: string;
  port: number;
  url?: string;
  error?: string;
  pairingCode?: string;
}

export interface DesktopWebHostPolicySnapshot {
  healthRequiresAuth: true;
  cors: "same-origin";
  allowHttpLan: true;
  allowRemoteControl: true;
}

export interface PairRemoteControlRequest {
  name?: string;
  origin: string;
  output?: "svg" | "terminal";
}
