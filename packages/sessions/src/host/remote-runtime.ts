import { spreadMessageSender } from "../message-sender.js";
import type { MessageSender } from "@spiritagent/api/types";
import { randomUUID } from "node:crypto";

import {
  createLlmMessageContentFromText,
  type ChatArchive,
  type JsonValue,
  type ToolAgentActiveSkill,
  type LlmMessage,
  type PendingAssistantAux,
  type PendingMcpResource,
  type PendingWorkspaceFile,
  type RuntimeApprovalDecision,
  type RuntimeEvent,
  type RuntimePendingApproval,
  type RuntimePendingQuestions,
  type RuntimeSubagentSessionArchiveEntry,
  type RuntimeSubagentSessionSummary,
  type RuntimeToolExecution,
  type RuntimeTurnResult,
} from "@spiritagent/agent-core";
import type { AskQuestionsResult } from "@spiritagent/agent-core";
import type { BridgeRuntimeSnapshot } from "@spiritagent/agent-core/host-bridge";
import { domainErrorPayload } from "@spiritagent/api/errors";
import type {
  WorkspaceCapabilityTrustDecision,
  WorkspaceCapabilityTrustRequest,
} from "@spiritagent/api/workspace-trust";
import type {
  RuntimePresentationEntry,
  RuntimePresentationState,
} from "../runtime-presentation.js";
import { modelRefsEqual, type ModelRef } from "@spiritagent/config";
import type { EffortToken, ProviderFinishReason } from "@spiritagent/provider";
import type { HostDreamScope, HostDreamSourceSessionRef } from "@spiritagent/automations/dreams";
import type { StoredSessionOrigin, TimelineTurnsUpdate } from "@spiritagent/api/stored-sessions";
import { isSessionId } from "../session-id.js";
import {
  requireServerConnector,
  type ServerNotificationListener,
  type ServerRpcClient,
} from "./server-connector.js";

import {
  parsePendingSubagentStatusText,
  stripSubagentSpinnerPrefix,
} from "../lib/subagent-display.js";
import type { DesktopToolRequest } from "@spiritagent/api/commands";
import type { PersistedDesktopTimelineTurnSnapshot } from "./chat-schema.js";
import { buildDesktopUiMarkdownPromptSection } from "./desktop-ui-markdown-prompt.js";
import { sameWorkspaceRoot } from "./service-utils.js";

type PresentationArchive = ChatArchive & {
  presentation?: RuntimePresentationState;
  desktopMessageTimeline?: PersistedDesktopTimelineTurnSnapshot[];
  desktopPresentationSequence?: number;
};

export interface RemoteUserTurn {
  text: string;
  sender?: MessageSender;
  inTurn?: true;
  explicitWorkspaceFiles: PendingWorkspaceFile[];
}

type PendingPresentationEvent =
  | { result: RuntimeTurnResult<unknown, DesktopToolRequest> }
  | { event: RuntimeEvent<DesktopToolRequest>; sequence: number }
  | { userTurn: RemoteUserTurn; clientTurnId?: string; sequence: number };

interface RemoteDesktopRuntimeInput {
  restorePresentation?: boolean;
  dataDir: string;
  /** Session to open; the daemon creates it when it does not hold it yet. */
  sessionId: string;
  workspaceRoot: string;
  modelRef: ModelRef;
  /** Per-session effort override (e.g., from an automation definition). */
  effort?: EffortToken;
  archive: ChatArchive;
  approvalLevel: "default" | "bypass-approval";
  /** Current web tool toggles; pushed on attach so reused daemon sessions re-sync with config.json. */
  webToolExposure?: { webFetchEnabled: boolean };
  /** Title of a session the daemon creates; an existing session keeps its own. */
  title?: string;
  workLocation?: import("@spiritagent/api/work-location").WorkLocationKind;
  worktreePath?: string;
  worktreeBranch?: string;
  /**
   * Force `session.replaceConfig` on attach even when the daemon session already runs the
   * requested model; inference-preference-only updates (reasoning/thinking/service tier) change
   * config.json without changing the model name, which the attach-time name comparison cannot see.
   */
  refreshDaemonConfig?: boolean;
  /** A deliberate preference edit supersedes the thread's local options. */
  resetThreadOptions?: boolean;
  /** A busy viewer can attach without completing a requested config change. */
  onConfigDeferred?: () => void;
  /** A wrapper swap shares the previous runtime's daemon attachment. */
  reuseAttachment?: boolean;
  sessionKind?: "default" | "side-chat" | "automation" | "dream-collector";
  origin?: Pick<StoredSessionOrigin, "automationId" | "automationRunId" | "sourceSessionId">;
  dreamScope?: HostDreamScope;
  dreamSourceSession?: HostDreamSourceSessionRef;
  /** Desktop Web: `<basic_info>` host override with page URL. */
  basicInfoHost?: { kind: "Web"; url: string };
  onActivity?: () => void;
  onWorkspaceCapabilityTrustRequested?: (
    requestId: string,
    request: WorkspaceCapabilityTrustRequest,
  ) => void;
  onExtensionUiRequested?: (request: {
    requestId: string;
    extensionId: string;
    viewId: string;
    params?: unknown;
  }) => void;
  onRemoteUserTurnSubmitted?: (input: RemoteUserTurn) => void;
  onFileChange?: (change: unknown) => void;
  onSessionTitleUpdated?: (sessionId: string, title: string) => void;
}

interface SessionCreateResult {
  sessionId: string;
  restoredFromDisk?: boolean;
}

function isNativeDesktopSessionId(sessionId: string): boolean {
  return isSessionId(sessionId);
}

function childArchiveIdentity(entry: RuntimeSubagentSessionArchiveEntry): string {
  return isNativeDesktopSessionId(entry.summary.sessionId)
    ? `${entry.summary.sessionId}\n${entry.summary.parentToolCallId}`
    : entry.summary.sessionId;
}

function childSummaryIdentity(summary: RuntimeSubagentSessionSummary): string {
  return isNativeDesktopSessionId(summary.sessionId)
    ? `${summary.sessionId}\n${summary.parentToolCallId}`
    : summary.sessionId;
}

interface SessionAttachResult {
  session: {
    sessionId: string;
    workspaceRoot: string;
    model: string;
    providerId?: string;
    approvalLevel?: "default" | "bypass-approval";
    restoredFromDisk?: boolean;
    initialized?: boolean;
    webFetchEnabled?: boolean;
    configLocked?: boolean;
    isBusy: boolean;
  };
  snapshot: BridgeRuntimeSnapshot<DesktopToolRequest>;
}

interface SessionPollResult {
  snapshot: BridgeRuntimeSnapshot<DesktopToolRequest>;
}

interface SessionTurnFinishedNotification {
  sessionId: string;
  stopReason: "completed" | "failed" | "cancelled";
  clientTurnId?: string;
  queued?: boolean;
  result?:
    | {
        kind: "completed";
        assistantText: string;
        finishReason?: ProviderFinishReason;
        toolExecutions: RuntimeToolExecution<DesktopToolRequest>[];
      }
    | {
        kind: "failed";
        error: string;
        providerError?: import("@spiritagent/provider").ProviderErrorDetail;
        toolExecutions: RuntimeToolExecution<DesktopToolRequest>[];
      };
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isDesktopToolRequest(value: unknown): value is DesktopToolRequest {
  // Host tools, MCP fetches and schema errors have no shared discriminator. Validate the enclosing execution.
  return isPlainRecord(value);
}

function isRuntimeToolExecution(value: unknown): value is RuntimeToolExecution<DesktopToolRequest> {
  if (!isPlainRecord(value)) {
    return false;
  }
  return (
    typeof value["toolCallId"] === "string" &&
    typeof value["toolName"] === "string" &&
    isDesktopToolRequest(value["request"]) &&
    typeof value["output"] === "string" &&
    typeof value["failed"] === "boolean"
  );
}

function parseRuntimeToolExecutions(raw: unknown): RuntimeToolExecution<DesktopToolRequest>[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  return raw.filter(isRuntimeToolExecution);
}

function isBridgeRuntimeSnapshot(
  value: unknown,
): value is BridgeRuntimeSnapshot<DesktopToolRequest> {
  return (
    isPlainRecord(value) &&
    typeof value["isBusy"] === "boolean" &&
    (value["pendingImagePaths"] === undefined || Array.isArray(value["pendingImagePaths"])) &&
    (value["pendingMcpResources"] === undefined || Array.isArray(value["pendingMcpResources"])) &&
    (value["childSessions"] === undefined || Array.isArray(value["childSessions"]))
  );
}

function isProviderErrorDetail(
  value: unknown,
): value is import("@spiritagent/provider").ProviderErrorDetail {
  if (!isPlainRecord(value)) {
    return false;
  }
  return (
    (value["code"] === undefined || typeof value["code"] === "string") &&
    (value["status"] === undefined ||
      (typeof value["status"] === "number" && Number.isFinite(value["status"]))) &&
    (value["param"] === undefined || typeof value["param"] === "string") &&
    (value["requestId"] === undefined || typeof value["requestId"] === "string") &&
    (value["providerId"] === undefined || typeof value["providerId"] === "string")
  );
}

function parseFinishReason(value: unknown): ProviderFinishReason | undefined {
  switch (value) {
    case undefined:
    case "stop":
    case "tool-calls":
    case "length":
    case "content-filter":
    case "error":
    case "other":
      return value;
    default:
      // Do not mistake a new or invalid reason for the absence of a provider signal.
      return "other";
  }
}

export function parseSessionTurnFinishedNotification(
  params: Record<string, unknown>,
): SessionTurnFinishedNotification | undefined {
  const sessionId = params["sessionId"];
  const stopReason = params["stopReason"];
  if (
    typeof sessionId !== "string" ||
    (stopReason !== "completed" && stopReason !== "failed" && stopReason !== "cancelled")
  ) {
    return undefined;
  }
  const rawResult = params["result"];
  let result: SessionTurnFinishedNotification["result"];
  if (isPlainRecord(rawResult)) {
    if (rawResult["kind"] === "completed" && typeof rawResult["assistantText"] === "string") {
      const finishReason = parseFinishReason(rawResult["finishReason"]);
      result = {
        kind: "completed",
        ...(finishReason ? { finishReason } : {}),
        assistantText: rawResult["assistantText"],
        toolExecutions: parseRuntimeToolExecutions(rawResult["toolExecutions"]),
      };
    } else if (rawResult["kind"] === "failed" && typeof rawResult["error"] === "string") {
      const providerError = isProviderErrorDetail(rawResult["providerError"])
        ? rawResult["providerError"]
        : undefined;
      result = {
        kind: "failed",
        error: rawResult["error"],
        ...(providerError ? { providerError } : {}),
        toolExecutions: parseRuntimeToolExecutions(rawResult["toolExecutions"]),
      };
    }
  }
  const clientTurnId =
    typeof params["clientTurnId"] === "string" ? params["clientTurnId"] : undefined;
  const queued = typeof params["queued"] === "boolean" ? params["queued"] : undefined;
  return {
    sessionId,
    stopReason,
    ...(clientTurnId !== undefined ? { clientTurnId } : {}),
    ...(queued !== undefined ? { queued } : {}),
    ...(result !== undefined ? { result } : {}),
  };
}

const EMPTY_SNAPSHOT: BridgeRuntimeSnapshot<DesktopToolRequest> = {
  pendingImagePaths: [],
  pendingMcpResources: [],
  hasPendingApproval: false,
  hasPendingManualApproval: false,
  hasPendingQuestions: false,
  childSessions: [],
  isBusy: false,
  approvalLevel: "default",
};

let sharedClientPromise: Promise<ServerRpcClient> | undefined;
const sharedClientConnectedListeners = new Set<(client: ServerRpcClient) => void>();

/** Runs for every new shared daemon connection, after its handshake (for example to re-attach hosts). */
export function onSharedDesktopServerClientConnected(
  listener: (client: ServerRpcClient) => void,
): () => void {
  sharedClientConnectedListeners.add(listener);
  return () => sharedClientConnectedListeners.delete(listener);
}

export async function sharedDesktopServerClient(dataDir: string): Promise<ServerRpcClient> {
  if (!sharedClientPromise) {
    const connecting = requireServerConnector()({
      dataDir,
      forwardStderr: Boolean(process.env.VITE_DEV_SERVER_URL?.trim()),
    })
      .then(async ({ client }) => {
        await client.call("server.initialize", {
          clientKind: "desktop",
          clientId: `desktop-${process.pid}`,
          refreshCatalogsSinceUnixMs: Math.floor(performance.timeOrigin),
        });
        client.onDisconnect(() => {
          if (sharedClientPromise === connecting) {
            sharedClientPromise = undefined;
          }
        });
        for (const listener of sharedClientConnectedListeners) {
          listener(client);
        }
        return client;
      })
      .catch((error) => {
        sharedClientPromise = undefined;
        throw error;
      });
    sharedClientPromise = connecting;
  }
  return sharedClientPromise;
}

/** Ask the daemon to re-read extension MCP into every live session. */
export async function notifyDesktopServerRefreshExtensions(dataDir: string): Promise<void> {
  try {
    const client = await sharedDesktopServerClient(dataDir);
    await client.call("host.refreshExtensions", {});
  } catch (error) {
    // Local extension mutation already succeeded; a down or unreachable daemon
    // must not fail install/enable/remove or skip the remaining local refresh.
    console.warn("[desktop-host] notifyDesktopServerRefreshExtensions failed", error);
  }
}

/** Close the process-wide daemon WebSocket so the server can idle-exit. */
export async function closeSharedDesktopServerClient(): Promise<void> {
  const pending = sharedClientPromise;
  sharedClientPromise = undefined;
  if (!pending) {
    return;
  }
  try {
    const client = await pending;
    client.close();
  } catch {
    // Connect/init may have failed; nothing left to close.
  }
}

function buildRemoteDesktopRuntime(
  client: ServerRpcClient,
  sessionId: string,
  restoredFromDisk: boolean,
  input: Pick<
    RemoteDesktopRuntimeInput,
    | "archive"
    | "onActivity"
    | "onWorkspaceCapabilityTrustRequested"
    | "onExtensionUiRequested"
    | "onRemoteUserTurnSubmitted"
    | "onFileChange"
    | "onSessionTitleUpdated"
  >,
): RemoteDesktopRuntime {
  return new RemoteDesktopRuntime(
    client,
    sessionId,
    input.archive,
    input.onActivity,
    input.onWorkspaceCapabilityTrustRequested,
    input.onExtensionUiRequested,
    input.onRemoteUserTurnSubmitted,
    input.onFileChange,
    input.onSessionTitleUpdated,
    restoredFromDisk,
  );
}

function sessionConfigInUse({ session, snapshot }: SessionAttachResult): boolean {
  return session.configLocked === true || session.isBusy || snapshot.isBusy;
}

async function applyRemoteSessionPreferences(
  runtime: RemoteDesktopRuntime,
  input: Pick<RemoteDesktopRuntimeInput, "approvalLevel" | "webToolExposure">,
  attached: SessionAttachResult,
): Promise<void> {
  const updates: Promise<unknown>[] = [];
  const currentApprovalLevel = attached.session.approvalLevel ?? attached.snapshot.approvalLevel;
  // A viewer's saved preference can predate a live revocation by another client.
  if (!sessionConfigInUse(attached) && currentApprovalLevel !== input.approvalLevel) {
    updates.push(
      runtime.clientCall("session.setApprovalLevel", { approvalLevel: input.approvalLevel }),
    );
  }
  // The daemon session resolves the toggles at creation,
  // so a reused session can lag behind a config.json edit made while it was running.
  if (
    input.webToolExposure &&
    attached.session.webFetchEnabled !== input.webToolExposure.webFetchEnabled
  ) {
    updates.push(
      runtime.clientCall("session.setWebToolExposure", {
        webFetchEnabled: input.webToolExposure.webFetchEnabled,
      }),
    );
  }
  if (updates.length > 0) {
    await Promise.all(updates);
  }
}

function daemonSessionModelDiffersFromRef(
  requested: ModelRef,
  daemonModel: string,
  daemonProviderId?: string,
): boolean {
  const expectedName = requested.name.trim();
  const expectedProviderId = requested.providerId.trim();
  if (!expectedName) {
    return daemonModel.trim() !== "" || (daemonProviderId?.trim() ?? "") !== "";
  }
  if (expectedName !== daemonModel) {
    return true;
  }
  if (expectedProviderId && daemonProviderId !== undefined) {
    return expectedProviderId !== daemonProviderId.trim();
  }
  return false;
}

async function syncDaemonSessionModelIfNeeded(
  client: Awaited<ReturnType<typeof sharedDesktopServerClient>>,
  input: Pick<
    RemoteDesktopRuntimeInput,
    "modelRef" | "refreshDaemonConfig" | "resetThreadOptions" | "onConfigDeferred"
  >,
  attached: SessionAttachResult,
): Promise<SessionAttachResult> {
  const selected = attached.snapshot.threadModel;
  const sameModel = modelRefsEqual(selected, input.modelRef);
  if (selected && (!input.refreshDaemonConfig || (input.resetThreadOptions && !sameModel))) {
    return attached;
  }
  if (
    input.refreshDaemonConfig !== true &&
    !daemonSessionModelDiffersFromRef(
      input.modelRef,
      attached.session.model,
      attached.session.providerId,
    )
  ) {
    return attached;
  }
  if (sessionConfigInUse(attached)) {
    input.onConfigDeferred?.();
    return attached;
  }
  try {
    await client.call("session.replaceConfig", {
      sessionId: attached.session.sessionId,
      modelRef: input.modelRef,
      ...(!input.refreshDaemonConfig || (!input.resetThreadOptions && sameModel)
        ? { preserveThreadModel: true }
        : {}),
    });
  } catch (error) {
    if (domainErrorPayload(error)?.code !== "session_busy") throw error;
    // The turn began after attach. Re-read both its snapshot and its ownership flags.
    input.onConfigDeferred?.();
    return client.call<SessionAttachResult>("session.attach", {
      sessionId: attached.session.sessionId,
    });
  }
  const polled = await client.call<SessionPollResult>("session.poll", {
    sessionId: attached.session.sessionId,
  });
  return {
    session: {
      ...attached.session,
      model: input.modelRef.name.trim() || attached.session.model,
      ...(input.modelRef.providerId.trim() ? { providerId: input.modelRef.providerId.trim() } : {}),
    },
    snapshot: polled.snapshot,
  };
}

/**
 * Opens the daemon session of a Workbench session and attaches to it. Opening is idempotent:
 * the daemon returns the live session, restores a stored one, or creates it.
 */
export async function openRemoteDesktopRuntime(
  input: RemoteDesktopRuntimeInput,
): Promise<RemoteDesktopRuntime> {
  const client = await sharedDesktopServerClient(input.dataDir);
  const created = await client.call<SessionCreateResult>("session.create", {
    sessionId: input.sessionId,
    deferCatalogRefresh: input.sessionKind === undefined || input.sessionKind === "default",
    workspaceRoot: input.workspaceRoot,
    modelRef: input.modelRef,
    ...(input.effort !== undefined ? { effort: input.effort } : {}),
    approvalLevel: input.approvalLevel,
    ...(input.webToolExposure ? { webFetchEnabled: input.webToolExposure.webFetchEnabled } : {}),
    ...(input.title?.trim() ? { title: input.title.trim() } : {}),
    workLocation: input.workLocation,
    ...(input.worktreePath ? { worktreePath: input.worktreePath } : {}),
    ...(input.worktreeBranch ? { worktreeBranch: input.worktreeBranch } : {}),
    ...(input.sessionKind ? { kind: input.sessionKind } : {}),
    ...(input.origin ? { origin: input.origin } : {}),
    ...(input.dreamScope ? { dreamScope: input.dreamScope } : {}),
    ...(input.dreamSourceSession ? { dreamSourceSession: input.dreamSourceSession } : {}),
    ...(input.sessionKind === "dream-collector"
      ? {}
      : {
          hostUiPromptSection: buildDesktopUiMarkdownPromptSection(),
        }),
    ...(input.basicInfoHost ? { basicInfoHost: input.basicInfoHost } : {}),
  });
  const attached = await client.call<SessionAttachResult>("session.attach", {
    sessionId: created.sessionId,
  });
  let runtime: RemoteDesktopRuntime | undefined;
  try {
    const daemonWorkspaceRoot = attached.session.workspaceRoot?.trim();
    if (daemonWorkspaceRoot && !sameWorkspaceRoot(daemonWorkspaceRoot, input.workspaceRoot)) {
      throw new Error(`The session belongs to a different workspace: ${daemonWorkspaceRoot}`);
    }
    const synced = await syncDaemonSessionModelIfNeeded(client, input, attached);
    const restoredFromDisk =
      created.restoredFromDisk === true || synced.session.restoredFromDisk === true;
    const isFreshEmptyDraft =
      !restoredFromDisk &&
      synced.session.initialized === false &&
      !synced.snapshot.isBusy &&
      !synced.snapshot.hasPendingApproval &&
      !synced.snapshot.hasPendingQuestions &&
      (synced.snapshot.childSessions?.length ?? 0) === 0 &&
      (synced.snapshot.pendingImagePaths?.length ?? 0) === 0 &&
      (synced.snapshot.pendingMcpResources?.length ?? 0) === 0;
    runtime = buildRemoteDesktopRuntime(client, created.sessionId, restoredFromDisk, input);
    await runtime.initializeFromSnapshot(synced.snapshot, input.restorePresentation, {
      skipArchiveExport: isFreshEmptyDraft,
    });
    // The daemon session may be older than this host's settings, so they are applied again.
    await applyRemoteSessionPreferences(runtime, input, synced);
    return runtime;
  } catch (error) {
    await runtime?.dispose().catch(() => undefined);
    if (!input.reuseAttachment) {
      await client.call("session.detach", { sessionId: created.sessionId }).catch(() => undefined);
    }
    throw error;
  }
}

interface ChildEventDrain {
  sessionId: string;
  parentToolCallId: string;
  archive?: RuntimeSubagentSessionArchiveEntry;
  userTurn?: { text: string; sender?: MessageSender };
  events: RuntimeEvent<DesktopToolRequest>[];
}

export class RemoteDesktopRuntime {
  composerPrediction: import("@spiritagent/api/types").ComposerPrediction | undefined;
  get threadModel() {
    return this.snapshot.threadModel;
  }
  async setWorktreeStarting(active: boolean): Promise<void> {
    await this.client.call("session.setWorktreeStarting", { sessionId: this.sessionId, active });
  }

  async generateWorktreeNames(input: {
    task: string;
    baseBranch: string;
    repoRoot: string;
  }): Promise<{ worktreeName: string; branchName: string }> {
    return this.client.call("session.generateWorktreeNames", {
      sessionId: this.sessionId,
      ...input,
    });
  }

  async setComposerPredictionInterest(active: boolean): Promise<void> {
    await this.client.call("session.setComposerPredictionInterest", {
      sessionId: this.sessionId,
      active,
    });
  }

  private snapshot: BridgeRuntimeSnapshot<DesktopToolRequest> = { ...EMPTY_SNAPSHOT };
  private archive: ChatArchive;
  private events: (PendingPresentationEvent | undefined)[] = [];
  private eventsHead = 0;
  private projectedPresentationSequence = 0;
  private restoringPresentation = false;
  private receivedDuringRestore: RuntimePresentationEntry[] = [];
  private restoredPresentation: PresentationArchive | undefined;
  private pendingAssistantTextStore = "";
  private thinkingTextStore = "";
  private compactionTextStore = "";
  private pendingAuxKind: PendingAssistantAux["kind"] | undefined;
  private thinkingSpinnerIndexStore = 0;
  private archiveMessages: ChatArchive["messages"];
  private archiveAssistantAux: ChatArchive["assistantAux"];
  private childEventDrains: ChildEventDrain[] = [];
  private readonly childPendingAux = new Map<string, PendingAssistantAux>();
  private archiveRefreshPromise: Promise<void> | undefined;
  private readonly unsubscribe: () => void;
  private notificationListenerDropped = false;
  private readonly pendingLocalClientTurnIds = new Set<string>();
  private mutationTail: Promise<void> = Promise.resolve();
  private mutationError: unknown;
  /** Serializes timeline pushes; failures are logged and never poison the chain. */
  private timelinePushTail: Promise<void> = Promise.resolve();

  constructor(
    private readonly client: ServerRpcClient,
    readonly sessionId: string,
    archive: ChatArchive,
    private readonly onActivity?: () => void,
    private readonly onWorkspaceCapabilityTrustRequested?: (
      requestId: string,
      request: WorkspaceCapabilityTrustRequest,
    ) => void,
    private readonly onExtensionUiRequested?: (request: {
      requestId: string;
      extensionId: string;
      viewId: string;
      params?: unknown;
    }) => void,
    private readonly onRemoteUserTurnSubmitted?: (input: RemoteUserTurn) => void,
    private readonly onFileChange?: (change: unknown) => void,
    private readonly onSessionTitleUpdated?: (sessionId: string, title: string) => void,
    readonly restoredFromDisk = false,
  ) {
    this.archive = structuredClone(archive);
    this.archiveMessages = structuredClone(archive.messages);
    this.archiveAssistantAux = structuredClone(archive.assistantAux);
    const listener: ServerNotificationListener = (notification) => {
      this.handleNotification(notification.method, notification.params);
    };
    this.unsubscribe = client.onNotification(listener);
  }

  async initializeFromSnapshot(
    snapshot: BridgeRuntimeSnapshot<DesktopToolRequest>,
    restorePresentation = false,
    options?: { skipArchiveExport?: boolean },
  ): Promise<void> {
    this.restoringPresentation = restorePresentation;
    this.snapshot = snapshot;
    if (options?.skipArchiveExport === true) {
      this.restoredPresentation = undefined;
      if (this.receivedDuringRestore.length === 0) {
        this.restoringPresentation = false;
      }
      return;
    }
    await this.refreshArchive();
    this.restoredPresentation = this.archive as PresentationArchive;
    if (
      !this.restoredPresentation.presentation?.entries.length &&
      !this.restoredPresentation.desktopMessageTimeline &&
      this.receivedDuringRestore.length === 0
    ) {
      this.restoringPresentation = false;
    }
  }

  takeRestoredPresentation() {
    const archive = this.restoredPresentation;
    this.restoredPresentation = undefined;
    this.restoringPresentation = false;
    if (!archive) return undefined;
    const sequence = archive.presentation?.sequence ?? 0;
    const entries = [
      ...(archive.presentation?.entries ?? []),
      ...this.receivedDuringRestore.filter((entry) => entry.sequence > sequence),
    ];
    this.receivedDuringRestore = [];
    this.events = this.events
      .slice(this.eventsHead)
      .filter((entry) => entry && ("result" in entry || entry.sequence > sequence));
    this.eventsHead = 0;
    for (const entry of entries) {
      if (entry.kind === "runtime") {
        this.applyRuntimeEvent(entry.event as RuntimeEvent<DesktopToolRequest>);
      }
    }
    this.projectedPresentationSequence = entries.reduce(
      (latest, entry) => Math.max(latest, entry.sequence),
      sequence,
    );
    return {
      timeline: archive.desktopMessageTimeline,
      /** Presentation sequence the daemon stored `timeline` at. */
      timelineSequence: archive.desktopPresentationSequence ?? 0,
      entries,
      notifications: archive.backgroundTaskNotifications ?? [],
    };
  }

  private dropNotificationListener(): void {
    if (this.notificationListenerDropped) {
      return;
    }
    this.notificationListenerDropped = true;
    this.unsubscribe();
  }

  /** Drop notification subscription only; keeps daemon attachment (wrapper swap). */
  async dispose(): Promise<void> {
    this.dropNotificationListener();
    await this.awaitMutations();
    await this.timelinePushTail;
  }

  async close(options: { closeSession?: boolean } = {}): Promise<void> {
    this.dropNotificationListener();
    await this.awaitMutations();
    await this.timelinePushTail;
    await this.client.call(options.closeSession ? "session.close" : "session.detach", {
      sessionId: this.sessionId,
    });
  }

  /** Presentation sequence the projected timeline reflects. */
  presentationSequence(): number {
    return this.projectedPresentationSequence;
  }

  /**
   * Stores the changed turns of the projected timeline. Pushes stay ordered per session; a
   * failed push is logged and reported to `onFailure`, and nothing is retried.
   */
  pushDesktopTimeline(
    update: TimelineTurnsUpdate & {
      subagentTimelines?: Record<string, TimelineTurnsUpdate>;
      retainSubagentTimelines?: string[];
    },
    onFailure: () => void,
  ): void {
    const presentationSequence = this.projectedPresentationSequence;
    this.timelinePushTail = this.timelinePushTail.then(async () => {
      try {
        await this.client.call("session.pushDesktopTimeline", {
          sessionId: this.sessionId,
          presentationSequence,
          ...update,
        });
      } catch (error) {
        console.warn("[desktop-host] pushDesktopTimeline failed", error);
        onFailure();
      }
    });
  }

  /** Resolves once every queued timeline push has been sent. */
  async timelinePushesSettled(): Promise<void> {
    await this.timelinePushTail;
  }

  async clientCall(method: string, params: Record<string, unknown>): Promise<unknown> {
    return this.client.call(method, { sessionId: this.sessionId, ...params });
  }

  needsProjection(): boolean {
    return this.eventsHead < this.events.length;
  }

  async startUserTurnStreaming(
    text: string,
    explicitImages: string[] = [],
    explicitWorkspaceFiles: PendingWorkspaceFile[] = [],
    activeSkills: ToolAgentActiveSkill[] = [],
    /** The user message of the turn; the daemon records a rewind checkpoint for it. */
    rewind?: { messageId: number; messageIndex: number; timelineTurns: number },
  ): Promise<void> {
    await this.awaitMutations();
    const previous = this.snapshot;
    const submitting = { ...previous, isBusy: true };
    this.snapshot = submitting;
    const clientTurnId = randomUUID();
    this.pendingLocalClientTurnIds.add(clientTurnId);
    try {
      await this.client.call("session.submitUserTurn", {
        sessionId: this.sessionId,
        clientTurnId,
        text,
        explicitImages,
        explicitWorkspaceFiles,
        activeSkills,
        ...(rewind ? { rewind } : {}),
      });
    } catch (error) {
      this.pendingLocalClientTurnIds.delete(clientTurnId);
      // A rejected submission has no turn-finished event. Only undo our own
      // optimistic state, since another client's notification can arrive first.
      if (this.snapshot === submitting) this.snapshot = previous;
      throw error;
    }
  }

  async continueAssistantCompletionStreaming(): Promise<void> {
    await this.awaitMutations();
    this.snapshot = { ...this.snapshot, isBusy: true };
    await this.client.call("session.continueAssistantCompletion", { sessionId: this.sessionId });
  }

  async startManualForegroundCompaction(): Promise<void> {
    await this.awaitMutations();
    this.snapshot = { ...this.snapshot, isBusy: true };
    await this.client.call("session.compactHistory", { sessionId: this.sessionId });
  }

  async continuePendingApproval(
    decision: RuntimeApprovalDecision,
    requestId?: string,
  ): Promise<void> {
    await this.awaitMutations();
    await this.client.call("session.replyPendingApproval", {
      sessionId: this.sessionId,
      decision,
      requestId,
    });
  }

  async continuePendingQuestions(result: AskQuestionsResult, requestId?: string): Promise<void> {
    await this.awaitMutations();
    await this.client.call("session.replyPendingQuestions", {
      sessionId: this.sessionId,
      result,
      requestId,
    });
  }

  async poll(): Promise<void> {
    await this.awaitMutations();
    await this.archiveRefreshPromise;
  }

  abort(): void {
    this.snapshot = { ...this.snapshot, isBusy: false };
    this.enqueueMutation("session.abort", {});
  }

  replaceFromArchive(archive: ChatArchive): void {
    this.archive = structuredClone(archive);
    this.archiveMessages = structuredClone(archive.messages);
    this.archiveAssistantAux = structuredClone(archive.assistantAux);
    this.enqueueMutation("session.replaceFromArchive", {
      archive,
    });
  }

  replaceHistory(history: ChatArchive["llmHistory"]): void {
    this.replaceFromArchive({ ...this.archive, llmHistory: structuredClone(history) });
  }

  toArchive(
    messages: ChatArchive["messages"],
    assistantAux: ChatArchive["assistantAux"],
  ): ChatArchive {
    this.archiveMessages = structuredClone(messages);
    this.archiveAssistantAux = structuredClone(assistantAux);
    return {
      ...structuredClone(this.archive),
      messages: structuredClone(messages),
      assistantAux: structuredClone(assistantAux),
    };
  }

  history(): readonly LlmMessage[] {
    return this.archive.llmHistory as readonly LlmMessage[];
  }

  requestTrace(): readonly JsonValue[] {
    return [];
  }

  drainEvents(): RuntimeEvent<DesktopToolRequest>[] {
    const events: RuntimeEvent<DesktopToolRequest>[] = [];
    while (this.eventsHead < this.events.length) {
      const entry = this.events[this.eventsHead]!;
      // Only takeCompletedTurnResult may cross a finish, including after a light tick.
      if ("result" in entry || ("userTurn" in entry && events.length > 0)) break;
      this.advancePresentationHead();
      this.projectedPresentationSequence = Math.max(
        this.projectedPresentationSequence,
        entry.sequence,
      );
      if ("userTurn" in entry) {
        if (!entry.clientTurnId || !this.pendingLocalClientTurnIds.delete(entry.clientTurnId)) {
          this.onRemoteUserTurnSubmitted?.(entry.userTurn);
          this.onActivity?.();
        }
      } else {
        events.push(entry.event);
      }
    }
    return events;
  }

  private advancePresentationHead(): void {
    // Clear before callbacks so re-entrant drains see only the remaining entries.
    this.events[this.eventsHead++] = undefined;
    if (this.eventsHead >= this.events.length) {
      this.events.length = 0;
      this.eventsHead = 0;
    } else if (this.eventsHead >= 1024 && this.eventsHead * 2 >= this.events.length) {
      this.events = this.events.slice(this.eventsHead);
      this.eventsHead = 0;
    }
  }

  takeCompletedTurnResult(): RuntimeTurnResult<unknown, DesktopToolRequest> | undefined {
    const entry = this.events[this.eventsHead];
    if (!entry || !("result" in entry)) return undefined;
    this.advancePresentationHead();
    return entry.result;
  }

  takeCompletedManualForegroundCompactionResult(): undefined {
    return undefined;
  }

  tickThinkingSpinner(): void {
    if (this.snapshot.isBusy) {
      this.thinkingSpinnerIndexStore = (this.thinkingSpinnerIndexStore + 1) % 4;
      return;
    }
    this.thinkingSpinnerIndexStore = 0;
  }

  isBusy(): boolean {
    return this.snapshot.isBusy;
  }

  hasPendingApproval(): boolean {
    return this.snapshot.hasPendingApproval;
  }

  hasPendingQuestions(): boolean {
    return this.snapshot.hasPendingQuestions;
  }

  currentPendingApproval(): RuntimePendingApproval<DesktopToolRequest> | undefined {
    return this.snapshot.currentPendingApproval;
  }

  currentPendingQuestions(): RuntimePendingQuestions<DesktopToolRequest> | undefined {
    return this.snapshot.currentPendingQuestions;
  }

  pendingUserTurn(): string | undefined {
    return this.snapshot.pendingUserTurn;
  }

  pendingAssistantText(): string {
    return this.pendingAssistantTextStore;
  }

  thinkingText(): string {
    return this.thinkingTextStore;
  }

  compactionText(): string {
    return this.compactionTextStore;
  }

  expectLiveReasoningPlaceholder(): void {
    if (
      this.snapshot.isBusy &&
      !this.snapshot.hasPendingApproval &&
      !this.snapshot.hasPendingQuestions
    ) {
      this.pendingAuxKind ??= "thinking";
    }
  }

  pendingAuxState(): PendingAssistantAux | undefined {
    const snapshotAux = this.snapshot.pendingAuxState;
    if (snapshotAux && parsePendingSubagentStatusText(snapshotAux.statusText)) {
      const status = stripSubagentSpinnerPrefix(snapshotAux.statusText);
      return {
        ...snapshotAux,
        statusText: `${this.thinkingSpinnerFrame()} ${status}`,
      };
    }
    return this.synthesizeLocalPendingAux(snapshotAux) ?? snapshotAux;
  }

  private thinkingSpinnerFrame(): string {
    return ["|", "/", "-", "\\"][this.thinkingSpinnerIndexStore] ?? "|";
  }

  /**
   * Daemon pushes session.snapshot only at approval/turn boundaries, not on
   * begin-assistant-response. Use the initial response kind locally so
   * empty pending assistant rows stay visible until thinking chunks arrive.
   */
  private synthesizeLocalPendingAux(
    snapshotAux: PendingAssistantAux | undefined,
  ): PendingAssistantAux | undefined {
    if (!this.snapshot.isBusy) {
      return undefined;
    }
    if (this.snapshot.hasPendingApproval || this.snapshot.hasPendingQuestions) {
      return undefined;
    }

    const frame = this.thinkingSpinnerFrame();
    const compaction = this.compactionTextStore.trim();
    if (compaction) {
      return {
        kind: "compacting",
        statusText: `${frame} Compacting…`,
        detailText: compaction,
      };
    }

    const thinking = this.thinkingTextStore.trim();
    if (thinking) {
      return {
        kind: "thinking",
        statusText: `${frame} Thinking…`,
        detailText: thinking,
      };
    }

    if (!this.pendingAuxKind || (snapshotAux?.kind === "compacting" && snapshotAux.detailText)) {
      return undefined;
    }

    const kind = snapshotAux?.kind === "compacting" ? "compacting" : this.pendingAuxKind;
    return {
      kind,
      statusText: kind === "thinking" ? `${frame} Thinking…` : `${frame} Compacting…`,
    };
  }

  pendingImagePaths(): readonly string[] {
    return this.snapshot.pendingImagePaths;
  }

  pendingMcpResources(): readonly PendingMcpResource[] {
    return this.snapshot.pendingMcpResources;
  }

  async mcpAppReadResource(
    server: string,
    uri: string,
  ): Promise<import("@spiritagent/agent-core").McpAppResourcePayload> {
    return this.client.call<import("@spiritagent/agent-core").McpAppResourcePayload>(
      "session.mcpAppReadResource",
      {
        sessionId: this.sessionId,
        server,
        uri,
      },
    );
  }

  async mcpAppCallTool(
    server: string,
    tool: string,
    args?: Record<string, unknown>,
    approved?: boolean,
  ): Promise<import("@spiritagent/api/types").McpAppCallToolResponse> {
    return this.client.call<import("@spiritagent/api/types").McpAppCallToolResponse>(
      "session.mcpAppCallTool",
      {
        sessionId: this.sessionId,
        server,
        tool,
        ...(args !== undefined ? { arguments: args } : {}),
        ...(approved === true ? { approved: true } : {}),
      },
    );
  }

  async mcpAppUpdateModelContext(
    entry: import("@spiritagent/agent-core").ToolAgentMcpAppContext,
  ): Promise<void> {
    await this.client.call("session.mcpAppUpdateModelContext", {
      sessionId: this.sessionId,
      appId: entry.appId,
      server: entry.server,
      ...(entry.toolName ? { toolName: entry.toolName } : {}),
      ...(entry.text !== undefined ? { text: entry.text } : {}),
      ...(entry.structuredContent !== undefined
        ? { structuredContent: entry.structuredContent }
        : {}),
    });
  }

  backgroundToolStatus(): string | undefined {
    return this.snapshot.backgroundToolStatus;
  }

  childSessions(): readonly RuntimeSubagentSessionSummary[] {
    return this.snapshot.childSessions;
  }

  childSessionArchives(): readonly RuntimeSubagentSessionArchiveEntry[] {
    return (this.archive.subagentSessions ?? []) as RuntimeSubagentSessionArchiveEntry[];
  }

  childSessionArchive(sessionId: string): RuntimeSubagentSessionArchiveEntry | undefined {
    return this.childSessionArchives().find((entry) => entry.summary.sessionId === sessionId);
  }

  childSessionPendingAuxState(sessionId: string): PendingAssistantAux | undefined {
    return this.childPendingAux.get(sessionId);
  }

  drainActiveChildSessionEvents(): ChildEventDrain[] {
    const drains = this.childEventDrains;
    this.childEventDrains = [];
    return drains;
  }

  private handleNotification(method: string, rawParams: unknown): void {
    if (!rawParams || typeof rawParams !== "object") {
      return;
    }
    const params = rawParams as Record<string, unknown>;
    if (params["sessionId"] !== this.sessionId) {
      return;
    }
    if (method === "session.composerPrediction") {
      const prediction = params["prediction"];
      this.composerPrediction =
        prediction &&
        typeof prediction === "object" &&
        "sourceTurnId" in prediction &&
        typeof prediction.sourceTurnId === "string" &&
        "suggestion" in prediction &&
        typeof prediction.suggestion === "string"
          ? { sourceTurnId: prediction.sourceTurnId, suggestion: prediction.suggestion }
          : undefined;
      this.onActivity?.();
      return;
    }
    if (method === "runtime.event") {
      const event = params["event"] as RuntimeEvent<DesktopToolRequest>;
      if (event) {
        // Only live events supersede a snapshot. Replaying a previous turn's
        // terminal event must not discard a newer in-progress summary.
        if (
          this.snapshot.pendingAuxState?.kind === "compacting" &&
          ((event.kind === "update-pending-assistant-compaction" &&
            (event.finalized || !event.text)) ||
            event.kind === "assistant-response-completed" ||
            event.kind === "remove-pending-assistant")
        ) {
          this.snapshot = { ...this.snapshot, pendingAuxState: undefined };
        }
        const sequence =
          typeof params["presentationSequence"] === "number"
            ? params["presentationSequence"]
            : this.projectedPresentationSequence;
        if (this.restoringPresentation) {
          this.receivedDuringRestore.push({ kind: "runtime", event, sequence });
          return;
        }
        this.applyRuntimeEvent(event);
        this.events.push({ event, sequence });
        this.onActivity?.();
      }
      return;
    }
    if (method === "session.userTurnSubmitted" && typeof params["text"] === "string") {
      const clientTurnId =
        typeof params["clientTurnId"] === "string" ? params["clientTurnId"] : undefined;
      const userTurn: RemoteUserTurn = {
        text: params["text"],
        ...spreadMessageSender(params["sender"]),
        ...(params["inTurn"] === true ? { inTurn: true } : {}),
        explicitWorkspaceFiles: Array.isArray(params["explicitWorkspaceFiles"])
          ? (params["explicitWorkspaceFiles"] as PendingWorkspaceFile[])
          : [],
      };
      if (this.restoringPresentation) {
        this.receivedDuringRestore.push({
          kind: "user",
          sequence:
            typeof params["presentationSequence"] === "number" ? params["presentationSequence"] : 0,
          ...userTurn,
          clientTurnId,
        });
        return;
      }
      this.archive.llmHistory.push({
        role: "user",
        content: createLlmMessageContentFromText(params["text"]),
      });
      this.events.push({
        userTurn,
        clientTurnId,
        sequence:
          typeof params["presentationSequence"] === "number"
            ? params["presentationSequence"]
            : this.projectedPresentationSequence,
      });
      this.onActivity?.();
      return;
    }
    if (method === "session.snapshot" && isBridgeRuntimeSnapshot(params["snapshot"])) {
      const incoming = params["snapshot"];
      this.snapshot = { ...EMPTY_SNAPSHOT, ...incoming };
      this.applyNativeChildSessionSummaries(incoming.childSessions ?? []);
      this.onActivity?.();
      return;
    }
    if (method === "session.turnFinished") {
      if (this.restoringPresentation) return;
      const notification = parseSessionTurnFinishedNotification(params);
      if (!notification) return;
      this.applyTurnFinished(notification);
      this.onActivity?.();
      return;
    }
    if (method === "session.fileChanged") {
      this.onFileChange?.(params["change"]);
      return;
    }
    if (method === "session.titleUpdated" && typeof params["title"] === "string") {
      this.onSessionTitleUpdated?.(this.sessionId, params["title"]);
      this.onActivity?.();
      return;
    }
    if (method === "session.subagentEvents" && Array.isArray(params["drains"])) {
      let archivesChanged = false;
      for (const rawDrain of params["drains"]) {
        if (!rawDrain || typeof rawDrain !== "object") {
          continue;
        }
        const drain = rawDrain as Record<string, unknown>;
        const childSessionId = typeof drain["sessionId"] === "string" ? drain["sessionId"] : "";
        const parentToolCallId =
          typeof drain["parentToolCallId"] === "string" ? drain["parentToolCallId"] : "";
        if (!childSessionId || !parentToolCallId) {
          continue;
        }
        if (drain["pendingAux"]) {
          this.childPendingAux.set(childSessionId, drain["pendingAux"] as PendingAssistantAux);
        } else {
          this.childPendingAux.delete(childSessionId);
        }
        const archive =
          drain["archive"] && typeof drain["archive"] === "object"
            ? (drain["archive"] as RuntimeSubagentSessionArchiveEntry)
            : undefined;
        if (archive) archivesChanged = this.upsertChildSessionArchive(archive) || archivesChanged;
        const events = Array.isArray(drain["events"])
          ? (drain["events"] as RuntimeEvent<DesktopToolRequest>[])
          : [];
        const rawTurn = drain["userTurn"] as { text?: unknown; sender?: unknown } | undefined;
        const userTurn =
          typeof rawTurn?.text === "string" && rawTurn.text
            ? { text: rawTurn.text, ...spreadMessageSender(rawTurn.sender) }
            : undefined;
        if (events.length > 0 || userTurn) {
          this.childEventDrains.push({
            sessionId: childSessionId,
            parentToolCallId,
            events,
            ...(archive ? { archive } : {}),
            ...(userTurn ? { userTurn } : {}),
          });
        }
      }
      if (archivesChanged) {
        this.syncChildSessionSummariesFromArchives();
      }
      this.onActivity?.();
      return;
    }
    if (
      method === "workspace.trustRequested" &&
      typeof params["requestId"] === "string" &&
      params["request"]
    ) {
      this.onWorkspaceCapabilityTrustRequested?.(
        params["requestId"],
        params["request"] as WorkspaceCapabilityTrustRequest,
      );
      this.onActivity?.();
      return;
    }
    if (
      method === "session.extensionUiRequested" &&
      typeof params["requestId"] === "string" &&
      typeof params["extensionId"] === "string" &&
      typeof params["viewId"] === "string"
    ) {
      this.onExtensionUiRequested?.({
        requestId: params["requestId"],
        extensionId: params["extensionId"],
        viewId: params["viewId"],
        ...(params["params"] === undefined ? {} : { params: params["params"] }),
      });
      this.onActivity?.();
    }
  }

  private applyRuntimeEvent(event: RuntimeEvent<DesktopToolRequest>): void {
    switch (event.kind) {
      case "begin-assistant-response":
        this.pendingAssistantTextStore = "";
        this.thinkingTextStore = "";
        this.compactionTextStore = "";
        this.pendingAuxKind = event.auxKind ?? "thinking";
        break;
      case "assistant-chunk":
        this.pendingAssistantTextStore += event.text;
        break;
      case "replace-pending-assistant":
        this.pendingAssistantTextStore = event.text;
        break;
      case "update-pending-assistant-thinking":
        this.thinkingTextStore = event.text;
        break;
      case "assistant-thinking-segment-finalized":
        // Clear finalized text before the next placeholder can reuse it as live thinking.
        this.thinkingTextStore = "";
        break;
      case "remove-pending-assistant":
        this.pendingAuxKind = undefined;
        break;
      case "assistant-response-completed":
        this.pendingAuxKind = undefined;
        break;
      case "update-pending-assistant-compaction":
        this.compactionTextStore = event.finalized ? "" : event.text;
        if (event.finalized || !event.text) {
          // Only automatic compaction has a user turn waiting to resume.
          this.pendingAuxKind =
            event.finalized && this.snapshot.pendingUserTurn !== undefined ? "thinking" : undefined;
        }
        break;
      case "approval-requested":
        this.snapshot = {
          ...this.snapshot,
          hasPendingApproval: true,
          currentPendingApproval: event.approval,
        };
        break;
      case "questions-requested":
        this.snapshot = {
          ...this.snapshot,
          hasPendingQuestions: true,
          currentPendingQuestions: event.questions,
        };
        break;
      case "approval-resolved":
        this.snapshot = {
          ...this.snapshot,
          hasPendingApproval: false,
          currentPendingApproval: undefined,
        };
        break;
      default:
        break;
    }
  }

  private applyTurnFinished(params: SessionTurnFinishedNotification): void {
    if (params.queued) {
      if (params.clientTurnId) {
        this.pendingLocalClientTurnIds.delete(params.clientTurnId);
      }
      return;
    }
    this.pendingAuxKind = undefined;
    this.snapshot = { ...this.snapshot, isBusy: false };
    const result = params.result;
    if (result) {
      this.events.push({
        result: {
          ...result,
          state: undefined,
          requestTrace: [],
          compactions: [],
        },
      });
    }
    this.archiveRefreshPromise = this.refreshArchive().finally(() => {
      this.archiveRefreshPromise = undefined;
    });
  }

  private async refreshArchive(): Promise<void> {
    const previousNativeArchives = (
      (this.archive.subagentSessions ?? []) as RuntimeSubagentSessionArchiveEntry[]
    ).filter((entry) => isNativeDesktopSessionId(entry.summary.sessionId));
    const currentNativeSummaries = (this.snapshot.childSessions ?? []).filter((summary) =>
      isNativeDesktopSessionId(summary.sessionId),
    );
    const refreshed = await this.client.call<ChatArchive>("session.exportArchive", {
      sessionId: this.sessionId,
      messages: this.archiveMessages,
      assistantAux: this.archiveAssistantAux,
    });
    const refreshedSessions = (refreshed.subagentSessions ??
      []) as RuntimeSubagentSessionArchiveEntry[];
    const refreshedIds = new Set(refreshedSessions.map(childArchiveIdentity));
    this.archive = {
      ...refreshed,
      subagentSessions: [
        ...refreshedSessions,
        ...previousNativeArchives.filter((entry) => !refreshedIds.has(childArchiveIdentity(entry))),
      ] as ChatArchive["subagentSessions"],
    };
    this.syncChildSessionSummariesFromArchives();
    this.applyNativeChildSessionSummaries(currentNativeSummaries);
  }

  /**
   * Busy turns do not push full archives via session.snapshot; Desktop opens the
   * SubAgent viewer from childSessionArchives(). Call before setSubagentViewerTarget
   * so mid-turn clicks can resolve the child session.
   */
  async ensureChildSessionArchivesFresh(): Promise<void> {
    await this.awaitMutations();
    if (this.archiveRefreshPromise) {
      await this.archiveRefreshPromise;
    } else {
      this.archiveRefreshPromise = this.refreshArchive().finally(() => {
        this.archiveRefreshPromise = undefined;
      });
      await this.archiveRefreshPromise;
    }
    const nativeSummaries = (this.snapshot.childSessions ?? []).filter((summary) =>
      isNativeDesktopSessionId(summary.sessionId),
    );
    const fetchedArchives = await Promise.all(
      nativeSummaries.map((summary) =>
        this.client.call<RuntimeSubagentSessionArchiveEntry | null>(
          "session.subagentSessionArchive",
          {
            sessionId: this.sessionId,
            subagentSessionId: summary.sessionId,
            parentToolCallId: summary.parentToolCallId,
          },
        ),
      ),
    );
    let archivesChanged = false;
    for (const archive of fetchedArchives) {
      if (archive) archivesChanged = this.upsertChildSessionArchive(archive) || archivesChanged;
    }
    if (archivesChanged) this.syncChildSessionSummariesFromArchives();
  }

  private applyNativeChildSessionSummaries(
    summaries: readonly RuntimeSubagentSessionSummary[],
  ): void {
    const nativeSummaries = new Map(
      summaries
        .filter((summary) => isNativeDesktopSessionId(summary.sessionId))
        .map((summary) => [childSummaryIdentity(summary), summary]),
    );
    if (nativeSummaries.size === 0) return;
    const sessions = (this.archive.subagentSessions ?? []) as RuntimeSubagentSessionArchiveEntry[];
    this.archive = {
      ...this.archive,
      subagentSessions: sessions.map((entry) => {
        const summary = nativeSummaries.get(childArchiveIdentity(entry));
        return summary ? { ...entry, summary: { ...summary } } : entry;
      }) as ChatArchive["subagentSessions"],
    };
    this.snapshot = {
      ...this.snapshot,
      childSessions: [
        ...(this.snapshot.childSessions ?? []).map(
          (summary) => nativeSummaries.get(childSummaryIdentity(summary)) ?? summary,
        ),
        ...[...nativeSummaries.values()].filter(
          (summary) =>
            !(this.snapshot.childSessions ?? []).some(
              (candidate) => childSummaryIdentity(candidate) === childSummaryIdentity(summary),
            ),
        ),
      ],
    };
  }

  private upsertChildSessionArchive(entry: RuntimeSubagentSessionArchiveEntry): boolean {
    const sessionId = entry.summary?.sessionId?.trim();
    if (!sessionId) {
      return false;
    }
    const sessions = [
      ...(this.archive.subagentSessions ?? []),
    ] as RuntimeSubagentSessionArchiveEntry[];
    const index = sessions.findIndex(
      (session) => childArchiveIdentity(session) === childArchiveIdentity(entry),
    );
    if (index >= 0) {
      sessions[index] = entry;
    } else {
      sessions.push(entry);
    }
    this.archive = {
      ...this.archive,
      subagentSessions: sessions as ChatArchive["subagentSessions"],
    };
    return true;
  }

  private syncChildSessionSummariesFromArchives(): void {
    const sessions = (this.archive.subagentSessions ?? []) as RuntimeSubagentSessionArchiveEntry[];
    this.snapshot = {
      ...this.snapshot,
      childSessions: sessions.map((entry) => ({ ...entry.summary })),
    };
  }

  async abortShell(toolCallId: string): Promise<boolean> {
    const result = (await this.clientCall("session.abortShell", { toolCallId })) as {
      aborted?: boolean;
    };
    return result.aborted === true;
  }

  async moveTaskToBackground(toolCallId: string): Promise<void> {
    await this.clientCall("session.moveToBackground", { toolCallId });
  }

  async exportState(): Promise<{
    apiMessages: unknown[];
    requestTrace: unknown[];
    systemPrompts: Record<string, unknown>;
  }> {
    return this.clientCall("session.exportState", {}) as Promise<{
      apiMessages: unknown[];
      requestTrace: unknown[];
      systemPrompts: Record<string, unknown>;
    }>;
  }

  async setApprovalLevel(approvalLevel: "default" | "bypass-approval"): Promise<void> {
    await this.clientCall("session.setApprovalLevel", { approvalLevel });
  }

  async runSessionStart(source: "startup" | "resume" | "open"): Promise<void> {
    await this.clientCall("session.runSessionStart", { source });
  }

  async runSessionEnd(reason: "abort" | "close" | "switch"): Promise<void> {
    await this.clientCall("session.runSessionEnd", { reason });
  }

  async replyExtensionUi(requestId: string, result: unknown): Promise<void> {
    await this.clientCall("session.resolveExtensionUi", { requestId, result });
  }

  async replyWorkspaceCapabilityTrust(
    requestId: string,
    decision: WorkspaceCapabilityTrustDecision,
  ): Promise<void> {
    await this.clientCall("session.replyWorkspaceCapabilityTrust", { requestId, decision });
  }

  private enqueueMutation(method: string, params: Record<string, unknown>): void {
    const operation = this.mutationTail.then(async () => {
      await this.clientCall(method, params);
    });
    this.mutationTail = operation.catch((error) => {
      this.mutationError = error;
    });
  }

  private async awaitMutations(): Promise<void> {
    await this.mutationTail;
    if (this.mutationError !== undefined) {
      const error = this.mutationError;
      this.mutationError = undefined;
      throw error;
    }
  }
}
