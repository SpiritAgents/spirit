import type { SettingsSidebarTab } from "@/components/thread-sidebar";
import type { DesktopAgentMode } from "@spiritagent/ui/composer";
import type { FontPreference } from "@/lib/font";
import type { TranslucencyPreference } from "@/lib/translucency";
import type { RemoteControlEnrollment, RemoteControlState } from "@spiritagent/remote-control";
import type {
  AddMcpServerRequest,
  CreateRuleRequest,
  CreateSkillRequest,
  DeleteHookEntryRequest,
  DeleteMcpServerRequest,
  DeleteRuleRequest,
  DeleteSkillRequest,
  DesktopDreamOverviewItem,
  DesktopMcpServerInspection,
  DesktopSnapshot,
  ModelRef,
  ProviderAuthBeginRequest,
  ProviderAuthBeginResponse,
  ProviderAuthCancelRequest,
  ProviderAuthPollRequest,
  ProviderAuthPollResponse,
  ProviderConnectRequest,
  ProviderConnectResponse,
  ProviderContributionSummaryDto,
  ProviderDisconnectRequest,
  ProviderDisconnectResponse,
  ProviderInspectedInstanceDto,
  ProviderManualModelsAddRequest,
  ProviderManualModelsAddResponse,
  ProviderManualModelsRemoveRequest,
  ProviderManualModelsRemoveResponse,
  ProviderModelsRefreshRequest,
  ProviderModelsRefreshResponse,
  SaveHookEntryRequest,
  UpdateExtensionSettingsRequest,
} from "@spiritagent/api/types";

export type SettingsFormState = {
  activeModel: ModelRef;
  imageGenerationModel?: ModelRef;
  videoGenerationModel?: ModelRef;
  secondaryLanguageModel?: ModelRef;
  uiLocale: string;
  translucency: TranslucencyPreference;
  systemNotifications: boolean;
  trayIcon: boolean;
  /** Whether first-run onboarding (OOBE) has completed. */
  onboardingCompleted: boolean;
  agentMode: DesktopAgentMode;
  webHostEnabled: boolean;
  webHostHost: string;
  webHostPort: number;
  dreamEnabled: boolean;
  dreamDebugMode: boolean;
  lspEnabled: boolean;
  codeCompletionEnabled: boolean;
  commitAttributionEnabled: boolean;
  prAttributionEnabled: boolean;
  webFetchEnabled: boolean;
};

export type SettingsViewProps = {
  tab: SettingsSidebarTab;
  extensionSettingsId?: string | null;
  font: FontPreference;
  onFontChange: (value: FontPreference) => void;
  clickablePointerCursor: boolean;
  onClickablePointerCursorChange: (enabled: boolean) => void;
  fontSmoothing: boolean;
  onFontSmoothingChange: (enabled: boolean) => void;
  settings: SettingsFormState;
  snapshot: DesktopSnapshot | null;
  providerCatalog: readonly ProviderContributionSummaryDto[];
  providerInstances: readonly ProviderInspectedInstanceDto[];
  providerInstancesLoaded?: boolean;
  apiReady: boolean;
  busyAction: string;
  modelsBusy: boolean;
  modelsPreviewBusy: boolean;
  mcpsBusy: boolean;
  hooksBusy: boolean;
  skillsBusy: boolean;
  rulesBusy: boolean;
  extensionsBusy: boolean;
  isElectronShell: boolean;
  onSavePatch: (patch: Partial<SettingsFormState>) => Promise<boolean | void>;
  onPairRemoteControl?: (request: {
    name?: string;
    origin: string;
    output?: "svg" | "terminal";
  }) => Promise<RemoteControlEnrollment>;
  onApproveRemoteControlPairing?: (pairingId: string) => Promise<RemoteControlState>;
  onRejectRemoteControlPairing?: (pairingId: string) => Promise<RemoteControlEnrollment>;
  onCancelRemoteControlPairing?: (pairingId: string) => Promise<void>;
  onRevokeRemoteControlDevice?: (deviceId: string) => Promise<void>;
  onProviderConnect: (request: ProviderConnectRequest) => Promise<ProviderConnectResponse>;
  onProviderDisconnect: (request: ProviderDisconnectRequest) => Promise<ProviderDisconnectResponse>;
  onProviderModelsRefresh: (
    request: ProviderModelsRefreshRequest,
    options?: { reportError?: boolean },
  ) => Promise<ProviderModelsRefreshResponse>;
  onProviderManualModelsAdd: (
    request: ProviderManualModelsAddRequest,
  ) => Promise<ProviderManualModelsAddResponse>;
  onProviderManualModelsRemove: (
    request: ProviderManualModelsRemoveRequest,
  ) => Promise<ProviderManualModelsRemoveResponse>;
  onProviderAuthBegin: (request: ProviderAuthBeginRequest) => Promise<ProviderAuthBeginResponse>;
  onProviderAuthPoll: (request: ProviderAuthPollRequest) => Promise<ProviderAuthPollResponse>;
  onProviderAuthCancel: (request: ProviderAuthCancelRequest) => Promise<{ ok: true }>;
  onOpenExternalUrl?: (url: string) => Promise<void>;
  onAddMcpServer: (request: AddMcpServerRequest) => Promise<void>;
  onUpdateExtensionSettings: (request: UpdateExtensionSettingsRequest) => Promise<void>;
  onDeleteMcpServer: (request: DeleteMcpServerRequest) => Promise<void>;
  onSaveHookEntry: (request: SaveHookEntryRequest) => Promise<void>;
  onDeleteHookEntry: (request: DeleteHookEntryRequest) => Promise<void>;
  onInspectMcpServer: (name: string) => Promise<DesktopMcpServerInspection>;
  onCreateSkill: (request: CreateSkillRequest) => Promise<void>;
  onDeleteSkill: (request: DeleteSkillRequest) => Promise<void>;
  onCreateRule: (request: CreateRuleRequest) => Promise<void>;
  onDeleteRule: (request: DeleteRuleRequest) => Promise<void>;
  onListDreamsOverview: () => Promise<DesktopDreamOverviewItem[]>;
  /** Skills page "Generate Skill": returns to the main conversation area and inserts a create-skill Chip; natural language follows directly. */
  onGenerateSkillNavigate?: () => void;
  /** Rules page "Generate Rule": returns to the main conversation area and inserts a create-rule Chip. */
  onGenerateRuleNavigate?: () => void;
  /** Hooks page "Generate Hooks": returns to the main conversation area and inserts a create-hook Chip. */
  onGenerateHookNavigate?: () => void;
  /** Developer page: plays the context-compaction UI demo in the conversation area (no model call). */
  onStartCompactionUiDemo?: () => void;
  /** Developer page: loads an extremely long message list performance demo in the conversation area (no model call). */
  onStartLongConversationListDemo?: () => void;
  /** Developer page: tiles every tool approval form in the conversation area for style tuning (no model call). */
  onStartApprovalPreviewDemo?: () => void;
  /** Developer page: lists collapsed agent tool cards in the conversation area, expandable to their real details (no model call). */
  onStartToolCardPreviewDemo?: () => void;
  /** Windows Mica / macOS Vibrancy: the inner layer is transparent to avoid double-tint darkening with settings-shell. */
  useTranslucency?: boolean;
};
