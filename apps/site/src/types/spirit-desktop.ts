export type DesktopModelProvider =
  | "openai"
  | "anthropic"
  | "google"
  | "deepseek"
  | "custom"
  | "vercel-ai-gateway"
  | "openrouter";

type DesktopTransportKind = "chat-completions" | "responses" | "messages";

export type DesktopWorkspaceBinding = "project" | "none";

export interface DesktopAvailableWorkspace {
  label: string;
  path: string;
}

type DesktopModelReasoningEffort = "low" | "medium" | "high";
type DesktopModelOutputEffort = "default" | "low" | "medium" | "high" | "xhigh" | "max";
type DesktopModelDefaultEffort = Exclude<DesktopModelOutputEffort, "default">;

interface PreviewModelCatalogPricing {
  inputPerTokenUsd?: string;
  outputPerTokenUsd?: string;
  imagePerUnitUsd?: string;
  requestPerCallUsd?: string;
}

type DesktopModelCapability =
  | "languageModel"
  | "image"
  | "video"
  | "imageGeneration"
  | "videoGeneration";

interface PreviewModelCatalogEntry {
  id: string;
  displayName?: string;
  description?: string;
  pricing?: PreviewModelCatalogPricing;
  capabilities?: DesktopModelCapability[];
  supportedReasoningEfforts?: DesktopModelReasoningEffort[];
  effortSemantics?: "output";
  supportedEfforts?: DesktopModelDefaultEffort[];
  defaultEffort?: DesktopModelDefaultEffort;
  contextLength?: number;
}

export interface ModelProfileSnapshot {
  name: string;
  apiBase: string;
  provider?: DesktopModelProvider;
  /** The ui picker's structural contract. */
  providerId: string;
  ref: { providerId: string; name: string };
  transportKind?: DesktopTransportKind;
  keyConfigured?: boolean;
  reasoningEffort?: DesktopModelReasoningEffort;
  supportedReasoningEfforts?: DesktopModelReasoningEffort[];
  effortSemantics?: "output";
  effort?: DesktopModelOutputEffort;
  supportedEfforts?: DesktopModelDefaultEffort[];
  defaultEffort?: DesktopModelDefaultEffort;
  capabilities?: DesktopModelCapability[];
  contextLength?: number;
}

export interface DesktopModelCatalogHint {
  providerId: string;
  apiBase: string;
  modelIds: string[];
  fetchedAtUnixMs: number;
  provider?: DesktopModelProvider;
  transportKind?: DesktopTransportKind;
  modelCatalog?: PreviewModelCatalogEntry[];
}

export interface SessionListItem {
  path: string;
  displayName: string;
  modifiedAtUnixMs: number;
  workspaceRoot: string;
  gitBranch?: string;
  kind?: "stored" | "ephemeral";
  readOnly?: boolean;
  isBusy?: boolean;
  isBlocked?: boolean;
}

export type WorkspaceExplorerEntryKind = "file" | "dir";

export interface WorkspaceExplorerEntry {
  name: string;
  kind: WorkspaceExplorerEntryKind;
}

export interface WorkspaceExplorerListResult {
  entries: WorkspaceExplorerEntry[];
}

export interface ToolBlockSnapshot {
  toolCallId?: string;
  toolName: string;
  phase: "preview" | "pending-approval" | "running" | "succeeded" | "failed";
  headline: string;
  headlineDetail?: string;
  detailLines: string[];
  argsExcerpt?: string;
  outputExcerpt?: string;
  imagePaths?: string[];
}

export interface PlanSnapshot {
  path: string;
  exists: boolean;
  content: string;
}

export interface MessageAuxSnapshot {
  thinking?: string;
  compaction?: string;
}

export interface ConversationMessageSnapshot {
  id: number;
  role: "user" | "assistant";
  content: string;
  tool?: ToolBlockSnapshot;
  aux?: MessageAuxSnapshot;
  pending: boolean;
  canRewind?: boolean;
  browserElements?: Array<{
    id: string;
    tagName: string;
    url: string;
    pageUrl?: string;
  }>;
}
