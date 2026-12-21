import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import path from "node:path";

import type {
  BackgroundTaskNotification,
  BackgroundTaskRecord,
  JsonValue,
  ToolAgentActiveSkill,
  ToolAgentEnabledSkillCatalogEntry,
  LlmMessage,
  RuntimeApprovalDecision,
  RuntimeEvent,
  RuntimePendingApproval,
  RuntimePendingQuestions,
} from "@spiritagent/agent-core";
import {
  RUNTIME_EVENT,
  SESSION_ABORT,
  SESSION_ATTACH,
  SESSION_CREATE,
  SESSION_DETACH,
  SESSION_EXPORT_ARCHIVE,
  SESSION_REPLY_PENDING_APPROVAL,
  SESSION_REPLY_PENDING_QUESTIONS,
  SESSION_REPLY_TRUST,
  SESSION_RUN_SESSION_START,
  SESSION_SNAPSHOT,
  SESSION_SUBMIT_USER_TURN,
  SESSION_TITLE_UPDATED,
  SESSION_TURN_FINISHED,
  SESSION_WORKSPACE_CHANGED,
  WORKSPACE_TRUST_REQUESTED,
  type JsonRpcNotification,
  type SessionAttachResult,
  type SessionInfo,
} from "@spiritagent/server";

import { AcpDaemonConnection } from "./daemon-client.js";
import type { ServerRpcClient } from "@spiritagent/server/client";
import type { WorkspaceTrustDecision, WorkspaceTrustRequestPayload } from "./permission-bridge.js";
import { extractEnabledSkillCatalog, type DaemonCliMetadataSkillResponse } from "./skill-bridge.js";
import { type AcpServerConfig, type AcpSessionState } from "./types.js";

export type StopReason = "end_turn" | "refusal" | "cancelled";
export type EventSink = (sessionId: string, event: RuntimeEvent<JsonValue>) => void;
export type TrustRequestSink = (
  sessionId: string,
  requestId: string,
  request: WorkspaceTrustRequestPayload,
) => void;
export type TitleUpdatedSink = (sessionId: string, title: string) => void;

export interface SessionSummary {
  sessionId: string;
  workspaceRoot: string;
  enabledSkillCatalog: ToolAgentEnabledSkillCatalogEntry[];
}

export interface LoadedSessionState extends SessionSummary {
  history: LlmMessage[];
  backgroundTasks: BackgroundTaskRecord[];
  backgroundTaskNotifications: BackgroundTaskNotification[];
}

interface DaemonSnapshotLike {
  isBusy?: boolean;
  currentPendingApproval?: RuntimePendingApproval<JsonValue>;
  currentPendingQuestions?: RuntimePendingQuestions<JsonValue>;
  backgroundTasks?: BackgroundTaskRecord[];
  backgroundTaskNotifications?: BackgroundTaskNotification[];
}

function normalizeComparablePath(targetPath: string): string {
  const resolved = path.resolve(targetPath);
  return process.platform === "win32" || process.platform === "darwin"
    ? resolved.toLowerCase()
    : resolved;
}

function inferWorkspaceBinding(workspaceRoot: string): "project" | "none" {
  return normalizeComparablePath(workspaceRoot) === normalizeComparablePath(homedir())
    ? "none"
    : "project";
}

function isAttachedBusy(attached: SessionAttachResult): boolean {
  const snapshot = attached.snapshot as DaemonSnapshotLike | undefined;
  return Boolean(
    attached.session.isBusy || snapshot?.isBusy || (attached.session.queuedTurns ?? 0) > 0,
  );
}

interface TrackedSession extends AcpSessionState {
  onEvent: EventSink;
  onTrustRequest?: TrustRequestSink;
  onTitleUpdated?: TitleUpdatedSink;
  generation: number;
  /** `clientTurnId` of the ACP-submitted turn not yet confirmed finished or aborted on the daemon. */
  ownedTurnId?: string | undefined;
  closing: boolean;
  closingPromise?: Promise<void> | undefined;
  pendingAbort?: Promise<void> | undefined;
  pendingSubmit?: Promise<unknown> | undefined;
  needsReattach: boolean;
  workspaceChangeSeq: number;
  waiter?:
    | {
        generation: number;
        clientTurnId: string;
        resolve: (reason: StopReason) => void;
        reject: (error: unknown) => void;
      }
    | undefined;
  seenApprovalRequestIds: Set<string>;
  seenQuestionRequestIds: Set<string>;
  seenTrustRequestIds: Set<string>;
}

export interface SessionManagerOptions {
  onSessionDropped?: (sessionId: string) => void;
}

const REATTACH_CONCURRENCY = 8;
const MAX_SEEN_REQUEST_IDS = 256;

function addBoundedId(set: Set<string>, id: string, maxSize = MAX_SEEN_REQUEST_IDS): void {
  if (set.has(id)) {
    return;
  }
  if (set.size >= maxSize) {
    const oldest = set.values().next().value;
    if (oldest !== undefined) {
      set.delete(oldest);
    }
  }
  set.add(id);
}

/**
 * Thin ACP session manager backed by Spirit Server Daemon over WebSocket JSON-RPC.
 * Owns only client-side session tracking, prompt waiters, and notification routing.
 */
export class SessionManager {
  private readonly daemon: AcpDaemonConnection;
  private readonly ownsDaemon: boolean;
  private readonly onSessionDropped: ((sessionId: string) => void) | undefined;
  private readonly sessions = new Map<string, TrackedSession>();
  private readonly creating = new Set<Promise<unknown>>();
  private readonly openings = new Map<
    string,
    { workspaceRoot: string; promise: Promise<LoadedSessionState> }
  >();
  private readonly unsubscribeNotification: () => void;
  private readonly unsubscribeDisconnect: () => void;
  private readonly unsubscribeConnected: () => void;
  private shuttingDown = false;

  constructor(
    globalConfig: AcpServerConfig,
    daemon?: AcpDaemonConnection,
    options?: SessionManagerOptions,
  ) {
    this.ownsDaemon = daemon === undefined;
    this.onSessionDropped = options?.onSessionDropped;
    this.daemon =
      daemon ??
      new AcpDaemonConnection({
        dataDir: globalConfig.spiritDataDir,
        workspaceRoot: globalConfig.workspaceRoot,
      });
    this.unsubscribeNotification = this.daemon.onNotification((notification) => {
      this.handleNotification(notification);
    });
    this.unsubscribeDisconnect = this.daemon.onDisconnect((error) => {
      this.handleDisconnect(error);
    });
    this.unsubscribeConnected = this.daemon.onConnected((client) => this.reattachSessions(client));
  }

  async createSession(
    workspaceRoot: string,
    onEvent: EventSink,
    options?: {
      onTrustRequest?: TrustRequestSink;
      onTitleUpdated?: TitleUpdatedSink;
    },
  ): Promise<SessionSummary> {
    if (this.shuttingDown) {
      throw new Error("ACP host is shutting down.");
    }
    const task = this.doCreateSession(workspaceRoot, onEvent, options).finally(() => {
      this.creating.delete(task);
    });
    this.creating.add(task);
    return task;
  }

  private async doCreateSession(
    workspaceRoot: string,
    onEvent: EventSink,
    options?: {
      onTrustRequest?: TrustRequestSink;
      onTitleUpdated?: TitleUpdatedSink;
    },
  ): Promise<SessionSummary> {
    const info = await this.daemon.call<SessionInfo>(SESSION_CREATE, {
      workspaceRoot,
      requireConfiguredModel: true,
    });
    const initialWorkspaceRoot = info.workspaceRoot;
    const initialBinding = inferWorkspaceBinding(initialWorkspaceRoot);
    const attachPromise = this.daemon.call<SessionAttachResult>(SESSION_ATTACH, {
      sessionId: info.sessionId,
    });
    const skillCatalogPromise = this.shuttingDown
      ? Promise.resolve<ToolAgentEnabledSkillCatalogEntry[]>([])
      : this.loadSkillCatalog(initialWorkspaceRoot, undefined, initialBinding);
    let attached: SessionAttachResult;
    try {
      attached = await attachPromise;
    } catch (error) {
      await this.daemon
        .call(SESSION_DETACH, { sessionId: info.sessionId, closeIfUnattached: true })
        .catch(() => {});
      throw error;
    }
    const workspaceBinding = inferWorkspaceBinding(attached.session.workspaceRoot);
    const tracked: TrackedSession = {
      sessionId: attached.session.sessionId,
      workspaceRoot: attached.session.workspaceRoot,
      workspaceBinding,
      enabledSkillCatalog: [],
      onEvent,
      ...(options?.onTrustRequest ? { onTrustRequest: options.onTrustRequest } : {}),
      ...(options?.onTitleUpdated ? { onTitleUpdated: options.onTitleUpdated } : {}),
      generation: 0,
      closing: false,
      needsReattach: false,
      workspaceChangeSeq: 0,
      seenApprovalRequestIds: new Set(),
      seenQuestionRequestIds: new Set(),
      seenTrustRequestIds: new Set(),
    };
    this.sessions.set(tracked.sessionId, tracked);
    if (this.shuttingDown) {
      throw new Error("ACP host is shutting down.");
    }
    const workspaceUnchanged =
      normalizeComparablePath(attached.session.workspaceRoot) ===
        normalizeComparablePath(initialWorkspaceRoot) && workspaceBinding === initialBinding;
    tracked.enabledSkillCatalog = workspaceUnchanged
      ? await skillCatalogPromise
      : await this.loadSkillCatalog(attached.session.workspaceRoot, undefined, workspaceBinding);
    if (this.shuttingDown) {
      throw new Error("ACP host is shutting down.");
    }
    this.inspectSnapshotInteractions(tracked, attached.snapshot as DaemonSnapshotLike | undefined);
    return this.summary(tracked);
  }

  async loadSession(
    sessionId: string,
    workspaceRoot: string,
    onEvent: EventSink,
    options?: {
      onTrustRequest?: TrustRequestSink;
      onTitleUpdated?: TitleUpdatedSink;
      verifyLiveCredentials?: () => Promise<boolean>;
    },
  ): Promise<LoadedSessionState> {
    if (this.shuttingDown) {
      throw new Error("ACP host is shutting down.");
    }
    const closing = this.sessions.get(sessionId);
    if (closing?.closingPromise) {
      await closing.closingPromise.catch(() => {});
      if (this.shuttingDown) {
        throw new Error("ACP host is shutting down.");
      }
    }
    const live = this.sessions.get(sessionId);
    if (live && !live.closing) {
      if (path.resolve(live.workspaceRoot) !== path.resolve(workspaceRoot)) {
        throw new Error("The stored session belongs to a different workspace.");
      }
      if (options?.verifyLiveCredentials && !(await options.verifyLiveCredentials())) {
        throw new Error("Provider credentials are not configured.");
      }
      return this.fetchLoadedState(live);
    }
    const opening = this.openings.get(sessionId);
    if (opening) {
      if (path.resolve(opening.workspaceRoot) !== path.resolve(workspaceRoot)) {
        throw new Error("The stored session belongs to a different workspace.");
      }
      return opening.promise;
    }
    const promise = this.openExistingSession(sessionId, workspaceRoot, onEvent, options).finally(
      () => {
        this.openings.delete(sessionId);
      },
    );
    this.openings.set(sessionId, { workspaceRoot, promise });
    return promise;
  }

  private async openExistingSession(
    sessionId: string,
    workspaceRoot: string,
    onEvent: EventSink,
    options?: {
      onTrustRequest?: TrustRequestSink;
      onTitleUpdated?: TitleUpdatedSink;
      verifyLiveCredentials?: () => Promise<boolean>;
    },
  ): Promise<LoadedSessionState> {
    const info = await this.daemon.call<SessionInfo>(SESSION_CREATE, {
      sessionId,
      workspaceRoot,
      requireExisting: true,
      requireConfiguredModel: true,
    });
    // Daemon `openSession` returns already-live sessions (e.g. opened by Desktop/Web without
    // `requireConfiguredModel`, or kept live after credential removal) without re-running
    // `requireConfiguredModel`. Verify credentials only on those live-session hits so cold
    // `loadSession` stays free of extra `provider.listInstances` RPCs.
    if (
      options?.verifyLiveCredentials &&
      (!info.model?.trim() || info.hostKind !== "acp" || info.attachmentCount > 0)
    ) {
      if (!(await options.verifyLiveCredentials())) {
        throw new Error("Provider credentials are not configured.");
      }
    }
    const initialWorkspaceRoot = info.workspaceRoot;
    const initialBinding = inferWorkspaceBinding(initialWorkspaceRoot);
    const attachPromise = this.daemon.call<SessionAttachResult>(SESSION_ATTACH, {
      sessionId: info.sessionId,
    });
    const skillCatalogPromise = this.shuttingDown
      ? Promise.resolve<ToolAgentEnabledSkillCatalogEntry[]>([])
      : this.loadSkillCatalog(initialWorkspaceRoot, undefined, initialBinding);
    const exportPromise: Promise<
      { ok: true; value: { llmHistory?: LlmMessage[] } } | { ok: false; error: unknown }
    > = this.shuttingDown
      ? Promise.resolve({ ok: true as const, value: { llmHistory: [] } })
      : this.daemon
          .call<{ llmHistory?: LlmMessage[] }>(SESSION_EXPORT_ARCHIVE, {
            sessionId: info.sessionId,
            messages: [],
            assistantAux: [],
          })
          .then(
            (value) => ({ ok: true as const, value }),
            (error: unknown) => ({ ok: false as const, error }),
          );
    let attached: SessionAttachResult;
    try {
      attached = await attachPromise;
    } catch (error) {
      await this.daemon
        .call(SESSION_DETACH, { sessionId: info.sessionId, closeIfUnattached: true })
        .catch(() => {});
      throw error;
    }
    const workspaceBinding = inferWorkspaceBinding(attached.session.workspaceRoot);
    const tracked: TrackedSession = {
      sessionId: attached.session.sessionId,
      workspaceRoot: attached.session.workspaceRoot,
      workspaceBinding,
      enabledSkillCatalog: [],
      onEvent,
      ...(options?.onTrustRequest ? { onTrustRequest: options.onTrustRequest } : {}),
      ...(options?.onTitleUpdated ? { onTitleUpdated: options.onTitleUpdated } : {}),
      generation: 0,
      closing: false,
      needsReattach: false,
      workspaceChangeSeq: 0,
      seenApprovalRequestIds: new Set(),
      seenQuestionRequestIds: new Set(),
      seenTrustRequestIds: new Set(),
    };
    this.sessions.set(tracked.sessionId, tracked);
    if (this.shuttingDown) {
      throw new Error("ACP host is shutting down.");
    }
    const workspaceUnchanged =
      normalizeComparablePath(attached.session.workspaceRoot) ===
        normalizeComparablePath(initialWorkspaceRoot) && workspaceBinding === initialBinding;
    const [catalog, exportResult] = await Promise.all([
      workspaceUnchanged
        ? skillCatalogPromise
        : this.loadSkillCatalog(attached.session.workspaceRoot, undefined, workspaceBinding),
      exportPromise,
    ]);
    tracked.enabledSkillCatalog = catalog;
    if (this.shuttingDown) {
      throw new Error("ACP host is shutting down.");
    }
    if (!exportResult.ok) {
      throw exportResult.error;
    }
    const loaded = this.buildLoadedState(
      tracked,
      (attached.snapshot as DaemonSnapshotLike | undefined) ?? {},
      exportResult.value,
    );
    this.inspectSnapshotInteractions(tracked, attached.snapshot as DaemonSnapshotLike | undefined);
    return loaded;
  }

  private async fetchLoadedState(
    tracked: TrackedSession,
    existingSnapshot?: DaemonSnapshotLike,
  ): Promise<LoadedSessionState> {
    const [snapshot, exported] = await Promise.all([
      existingSnapshot !== undefined
        ? Promise.resolve(existingSnapshot)
        : this.daemon
            .call<{ snapshot?: DaemonSnapshotLike }>("session.poll", {
              sessionId: tracked.sessionId,
            })
            .then((result) => result?.snapshot ?? {}),
      this.daemon.call<{ llmHistory?: LlmMessage[] }>(SESSION_EXPORT_ARCHIVE, {
        sessionId: tracked.sessionId,
        messages: [],
        assistantAux: [],
      }),
    ]);
    return this.buildLoadedState(tracked, snapshot, exported);
  }

  private buildLoadedState(
    tracked: TrackedSession,
    snapshot: DaemonSnapshotLike,
    exported: { llmHistory?: LlmMessage[] } | undefined,
  ): LoadedSessionState {
    return {
      ...this.summary(tracked),
      history: Array.isArray(exported?.llmHistory) ? exported.llmHistory : [],
      backgroundTasks: Array.isArray(snapshot.backgroundTasks) ? snapshot.backgroundTasks : [],
      backgroundTaskNotifications: Array.isArray(snapshot.backgroundTaskNotifications)
        ? snapshot.backgroundTaskNotifications
        : [],
    };
  }

  async runSessionStartHook(sessionId: string, source: "startup" | "resume"): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (!session || session.closing || this.shuttingDown) {
      return;
    }
    await this.daemon
      .call(SESSION_RUN_SESSION_START, { sessionId, source })
      .catch((error: unknown) => {
        console.error(`[acp-server] sessionStart ${source} hook failed:`, error);
      });
  }

  private async loadSkillCatalog(
    workspaceRoot: string,
    client?: ServerRpcClient,
    workspaceBinding?: "project" | "none",
  ): Promise<ToolAgentEnabledSkillCatalogEntry[]> {
    try {
      const params = {
        workspaceRoot,
        ...(workspaceBinding ? { workspaceBinding } : {}),
      };
      const metadata = client
        ? await client.call<DaemonCliMetadataSkillResponse>("host.loadCliMetadata", params)
        : await this.daemon.call<DaemonCliMetadataSkillResponse>("host.loadCliMetadata", params);
      return extractEnabledSkillCatalog(metadata);
    } catch (error) {
      console.error("[acp-server] Failed to load skill catalog from daemon:", error);
      return [];
    }
  }

  async resolveActiveSkill(
    sessionId: string,
    entry: ToolAgentEnabledSkillCatalogEntry,
  ): Promise<ToolAgentActiveSkill> {
    const session = this.requireSession(sessionId);
    return this.daemon.call<ToolAgentActiveSkill>("host.resolveActiveSkill", {
      workspaceRoot: session.workspaceRoot,
      workspaceBinding: session.workspaceBinding,
      skill: {
        id: entry.id,
        name: entry.name,
        path: entry.path,
      },
    });
  }

  getSession(sessionId: string): AcpSessionState | undefined {
    const session = this.sessions.get(sessionId);
    return session && !session.closing ? session : undefined;
  }

  requireSession(sessionId: string): AcpSessionState {
    const session = this.sessions.get(sessionId);
    if (!session || session.closing) {
      throw new Error(`Session ${sessionId} not found`);
    }
    return session;
  }

  private abortRemote(
    session: TrackedSession,
    clientTurnId: string,
    client?: ServerRpcClient,
  ): Promise<void> {
    const previous = session.pendingAbort ?? Promise.resolve();
    const pendingSubmit = session.pendingSubmit;
    let abortCall!: Promise<void>;
    abortCall = previous
      .catch(() => {})
      .then(async () => {
        if (pendingSubmit) {
          await pendingSubmit.catch(() => {});
        }
        const payload = { sessionId: session.sessionId, clientTurnId };
        if (client) {
          await client.call(SESSION_ABORT, payload);
        } else {
          await this.daemon.call(SESSION_ABORT, payload);
        }
        if (session.ownedTurnId === clientTurnId) {
          session.ownedTurnId = undefined;
        }
      })
      .finally(() => {
        if (session.pendingAbort === abortCall) {
          session.pendingAbort = undefined;
        }
      });
    session.pendingAbort = abortCall;
    return abortCall;
  }

  async runPrompt(
    sessionId: string,
    text: string,
    images: string[],
    skills: ToolAgentActiveSkill[],
  ): Promise<StopReason> {
    const session = this.sessions.get(sessionId);
    if (!session || session.closing) {
      throw new Error(`Session ${sessionId} not found`);
    }

    if (session.pendingAbort) {
      // A prior `cancel()` already sent `session.abort`; wait for its reply (and preceding
      // `cancelled` notification) before checking whether the daemon turn is still active.
      await session.pendingAbort.catch(() => {});
    }

    const client = await this.daemon.ensureConnected();
    if (session.pendingAbort) {
      await session.pendingAbort.catch(() => {});
    }
    if (session.closing || this.sessions.get(sessionId) !== session) {
      throw new Error(`Session ${sessionId} not found`);
    }
    if (!client.isConnected()) {
      throw new Error("ACP daemon connection dropped before prompt submission.");
    }

    session.generation += 1;
    const generation = session.generation;
    const priorTurnId = session.waiter?.clientTurnId ?? session.ownedTurnId;
    if (session.waiter) {
      session.waiter.resolve("cancelled");
      session.waiter = undefined;
    }

    if (priorTurnId) {
      // Daemon broadcasts `session.turnFinished("cancelled")` before replying to `session.abort`,
      // so awaiting abort ensures the cancelled notification settles before the next waiter registers.
      await this.abortRemote(session, priorTurnId, client);
    }
    if (session.closing || session.generation !== generation) {
      return "cancelled";
    }
    if (this.sessions.get(sessionId) !== session) {
      throw new Error(`Session ${sessionId} not found`);
    }

    let resolveWaiter!: (reason: StopReason) => void;
    let rejectWaiter!: (error: unknown) => void;
    const completed = new Promise<StopReason>((resolve, reject) => {
      resolveWaiter = resolve;
      rejectWaiter = reject;
    });
    // Suppress unhandledRejection if `handleDisconnect` rejects `completed` while
    // `SESSION_SUBMIT_USER_TURN` is still in flight and also rejects.
    completed.catch(() => {});
    const clientTurnId = randomUUID();
    const waiter = {
      generation,
      clientTurnId,
      resolve: resolveWaiter,
      reject: rejectWaiter,
    };
    session.waiter = waiter;
    session.ownedTurnId = clientTurnId;

    let submitPromise!: Promise<unknown>;
    submitPromise = client
      .call(SESSION_SUBMIT_USER_TURN, {
        sessionId,
        text,
        clientTurnId,
        ...(images.length > 0 ? { explicitImages: images } : {}),
        ...(skills.length > 0 ? { activeSkills: skills } : {}),
      })
      .finally(() => {
        if (session.pendingSubmit === submitPromise) {
          session.pendingSubmit = undefined;
        }
      });
    session.pendingSubmit = submitPromise;

    try {
      await submitPromise;
    } catch (error) {
      if (session.waiter === waiter) {
        session.waiter = undefined;
      }
      if (client.isConnected() && session.ownedTurnId === clientTurnId) {
        session.ownedTurnId = undefined;
      }
      throw error;
    }

    return completed;
  }

  async cancel(sessionId: string): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (!session) {
      return;
    }
    session.generation += 1;
    const targetTurnId = session.waiter?.clientTurnId ?? session.ownedTurnId;
    if (session.waiter) {
      session.waiter.resolve("cancelled");
      session.waiter = undefined;
    }
    if (!targetTurnId) {
      return;
    }
    try {
      await this.abortRemote(session, targetTurnId);
    } catch (error) {
      console.error("[acp-server] session.abort failed:", error);
    }
  }

  releaseInteractionRequest(
    sessionId: string,
    kind: "approval" | "questions" | "trust",
    requestId: string,
  ): void {
    const session = this.sessions.get(sessionId);
    if (!session) {
      return;
    }
    if (kind === "approval") {
      session.seenApprovalRequestIds.delete(requestId);
    } else if (kind === "questions") {
      session.seenQuestionRequestIds.delete(requestId);
    } else {
      session.seenTrustRequestIds.delete(requestId);
    }
  }

  async replyPendingApproval(
    sessionId: string,
    decision: RuntimeApprovalDecision,
    requestId: string,
  ): Promise<void> {
    await this.daemon.call(SESSION_REPLY_PENDING_APPROVAL, {
      sessionId,
      decision,
      requestId,
    });
    this.sessions.get(sessionId)?.seenApprovalRequestIds.delete(requestId);
  }

  async replyPendingQuestions(
    sessionId: string,
    result: { status: "answered"; answers: unknown[] } | { status: "skipped" },
    requestId: string,
  ): Promise<void> {
    await this.daemon.call(SESSION_REPLY_PENDING_QUESTIONS, {
      sessionId,
      result,
      requestId,
    });
    this.sessions.get(sessionId)?.seenQuestionRequestIds.delete(requestId);
  }

  async replyWorkspaceTrust(
    requestId: string,
    decision: WorkspaceTrustDecision,
    sessionId?: string,
  ): Promise<void> {
    await this.daemon.call(SESSION_REPLY_TRUST, {
      requestId,
      decision,
    });
    if (sessionId) {
      this.sessions.get(sessionId)?.seenTrustRequestIds.delete(requestId);
      return;
    }
    for (const session of this.sessions.values()) {
      session.seenTrustRequestIds.delete(requestId);
    }
  }

  async closeSession(sessionId: string): Promise<void> {
    await this.openings.get(sessionId)?.promise.catch(() => {});
    const session = this.sessions.get(sessionId);
    if (!session) {
      return;
    }
    if (session.closingPromise) {
      return session.closingPromise;
    }
    session.closing = true;
    session.generation += 1;
    if (session.waiter) {
      session.waiter.resolve("cancelled");
      session.waiter = undefined;
    }

    let closeTask!: Promise<void>;
    closeTask = this.daemon
      .call(SESSION_DETACH, {
        sessionId,
        closeIfUnattached: true,
      })
      .then(
        () => {
          if (this.sessions.get(sessionId) === session) {
            this.sessions.delete(sessionId);
          }
        },
        (error: unknown) => {
          session.closing = false;
          throw error;
        },
      )
      .finally(() => {
        if (session.closingPromise === closeTask) {
          session.closingPromise = undefined;
        }
      });
    session.closingPromise = closeTask;
    return closeTask;
  }

  async deleteSession(sessionId: string): Promise<void> {
    await this.closeSession(sessionId);
    await this.daemon.call("session.deleteStored", { sessionId });
  }

  async shutdown(): Promise<void> {
    if (this.shuttingDown) {
      return;
    }
    this.shuttingDown = true;
    await Promise.allSettled([
      ...Array.from(this.creating),
      ...Array.from(this.openings.values(), (entry) => entry.promise),
    ]);
    const closeResults = await Promise.allSettled(
      Array.from(this.sessions.keys(), (id) => this.closeSession(id)),
    );
    this.unsubscribeNotification();
    this.unsubscribeDisconnect();
    this.unsubscribeConnected();
    if (this.ownsDaemon) {
      this.daemon.close();
    }
    const errors = closeResults.flatMap((entry) =>
      entry.status === "rejected" ? [entry.reason] : [],
    );
    if (errors.length > 0) {
      throw new AggregateError(errors, "ACP shutdown failed.");
    }
  }

  private summary(session: TrackedSession): SessionSummary {
    return {
      sessionId: session.sessionId,
      workspaceRoot: session.workspaceRoot,
      enabledSkillCatalog: session.enabledSkillCatalog,
    };
  }

  private handleNotification(notification: JsonRpcNotification): void {
    const params = (notification.params ?? {}) as Record<string, unknown>;
    const sessionId = typeof params["sessionId"] === "string" ? params["sessionId"] : undefined;
    if (!sessionId) {
      return;
    }
    const session = this.sessions.get(sessionId);
    if (!session || session.closing) {
      return;
    }

    switch (notification.method) {
      case RUNTIME_EVENT: {
        const event = params["event"] as RuntimeEvent<JsonValue> | undefined;
        if (!event || typeof event !== "object") {
          return;
        }
        if (event.kind === "approval-requested") {
          const requestId = event.approval.requestId;
          if (requestId) {
            if (session.seenApprovalRequestIds.has(requestId)) {
              return;
            }
            addBoundedId(session.seenApprovalRequestIds, requestId);
          }
          session.onEvent(sessionId, event);
          return;
        }
        if (event.kind === "questions-requested") {
          const requestId = event.questions.requestId;
          if (requestId) {
            if (session.seenQuestionRequestIds.has(requestId)) {
              return;
            }
            addBoundedId(session.seenQuestionRequestIds, requestId);
          }
          session.onEvent(sessionId, event);
          return;
        }
        if (event.kind === "approval-resolved") {
          session.onEvent(sessionId, event);
          return;
        }
        session.onEvent(sessionId, event);
        return;
      }

      case SESSION_SNAPSHOT: {
        this.inspectSnapshotInteractions(
          session,
          params["snapshot"] as DaemonSnapshotLike | undefined,
        );
        return;
      }

      case WORKSPACE_TRUST_REQUESTED: {
        const requestId = typeof params["requestId"] === "string" ? params["requestId"] : undefined;
        const request = params["request"] as WorkspaceTrustRequestPayload | undefined;
        if (!requestId || !request || session.seenTrustRequestIds.has(requestId)) {
          return;
        }
        addBoundedId(session.seenTrustRequestIds, requestId);
        session.onTrustRequest?.(sessionId, requestId, request);
        return;
      }

      case SESSION_TITLE_UPDATED: {
        const title = typeof params["title"] === "string" ? params["title"].trim() : "";
        if (title) {
          session.onTitleUpdated?.(sessionId, title);
        }
        return;
      }

      case SESSION_WORKSPACE_CHANGED: {
        const workspaceRoot =
          typeof params["workspaceRoot"] === "string" ? params["workspaceRoot"].trim() : "";
        if (!workspaceRoot) {
          return;
        }
        const workspaceBinding = params["workspaceBinding"] === "none" ? "none" : "project";
        const seq = (session.workspaceChangeSeq += 1);
        session.workspaceRoot = workspaceRoot;
        session.workspaceBinding = workspaceBinding;
        void this.loadSkillCatalog(workspaceRoot, undefined, workspaceBinding).then((catalog) => {
          if (
            !this.shuttingDown &&
            !session.closing &&
            this.sessions.get(sessionId) === session &&
            session.workspaceChangeSeq === seq
          ) {
            session.enabledSkillCatalog = catalog;
          }
        });
        return;
      }

      case SESSION_TURN_FINISHED: {
        const stopReasonRaw = params["stopReason"];
        if (
          stopReasonRaw !== "completed" &&
          stopReasonRaw !== "failed" &&
          stopReasonRaw !== "cancelled"
        ) {
          return;
        }
        const clientTurnId =
          typeof params["clientTurnId"] === "string" ? params["clientTurnId"] : undefined;
        if (session.ownedTurnId && clientTurnId === session.ownedTurnId) {
          session.ownedTurnId = undefined;
        }
        const waiter = session.waiter;
        if (!waiter || waiter.generation !== session.generation) {
          return;
        }
        if (clientTurnId !== waiter.clientTurnId) {
          return;
        }
        session.ownedTurnId = undefined;
        session.waiter = undefined;
        const stopReason: StopReason =
          stopReasonRaw === "completed"
            ? "end_turn"
            : stopReasonRaw === "failed"
              ? "refusal"
              : "cancelled";
        waiter.resolve(stopReason);
        return;
      }
    }
  }

  private inspectSnapshotInteractions(
    session: TrackedSession,
    snapshot: DaemonSnapshotLike | undefined,
  ): void {
    if (!snapshot || session.closing) {
      return;
    }
    const approval = snapshot.currentPendingApproval;
    if (approval && approval.requestId && !session.seenApprovalRequestIds.has(approval.requestId)) {
      addBoundedId(session.seenApprovalRequestIds, approval.requestId);
      session.onEvent(session.sessionId, {
        kind: "approval-requested",
        approval,
      });
    }
    const questions = snapshot.currentPendingQuestions;
    if (
      questions &&
      questions.requestId &&
      !session.seenQuestionRequestIds.has(questions.requestId)
    ) {
      addBoundedId(session.seenQuestionRequestIds, questions.requestId);
      session.onEvent(session.sessionId, {
        kind: "questions-requested",
        questions,
      });
    }
  }

  private async reattachSessions(client: ServerRpcClient): Promise<void> {
    const candidates = Array.from(this.sessions.entries()).filter(
      ([, session]) => session.needsReattach,
    );
    if (candidates.length === 0) {
      return;
    }

    const catalogCache = new Map<string, Promise<ToolAgentEnabledSkillCatalogEntry[]>>();
    const loadCatalogCoalesced = (
      workspaceRoot: string,
      workspaceBinding: "project" | "none",
    ): Promise<ToolAgentEnabledSkillCatalogEntry[]> => {
      const key = `${workspaceBinding}\0${normalizeComparablePath(workspaceRoot)}`;
      let pending = catalogCache.get(key);
      if (!pending) {
        pending = this.loadSkillCatalog(workspaceRoot, client, workspaceBinding);
        catalogCache.set(key, pending);
      }
      return pending;
    };

    const pendingInteractions: Array<
      | { sessionId: string; session: TrackedSession; snapshot: DaemonSnapshotLike | undefined }
      | undefined
    > = Array.from({ length: candidates.length });
    let nextIndex = 0;

    const worker = async (): Promise<void> => {
      while (nextIndex < candidates.length) {
        if (!client.isConnected()) {
          return;
        }
        const index = nextIndex;
        nextIndex += 1;
        const [sessionId, session] = candidates[index]!;
        if (!session.needsReattach) {
          continue;
        }
        let restoredOnDaemon = false;
        try {
          let attached: SessionAttachResult;
          try {
            // Prefer attaching directly when the session is still live on the daemon so a
            // transient disconnect never recreates or tears down an active session.
            attached = await client.call<SessionAttachResult>(SESSION_ATTACH, {
              sessionId,
            });
          } catch (attachError) {
            const message =
              attachError instanceof Error ? attachError.message : String(attachError);
            if (!client.isConnected() || !/session not found/i.test(message)) {
              throw attachError;
            }
            await client.call<SessionInfo>(SESSION_CREATE, {
              sessionId,
              workspaceRoot: session.workspaceRoot,
              requireExisting: true,
            });
            restoredOnDaemon = true;
            attached = await client.call<SessionAttachResult>(SESSION_ATTACH, {
              sessionId,
            });
          }
          // If the socket dropped after SESSION_ATTACH resolved but before this microtask
          // resumed, `handleDisconnect` already marked `needsReattach = true` — do not clear it.
          if (!client.isConnected()) {
            return;
          }
          const previousWorkspaceRoot = session.workspaceRoot;
          const previousWorkspaceBinding = session.workspaceBinding;
          const nextWorkspaceBinding = inferWorkspaceBinding(attached.session.workspaceRoot);
          session.needsReattach = false;
          session.workspaceRoot = attached.session.workspaceRoot;
          session.workspaceBinding = nextWorkspaceBinding;
          if (!isAttachedBusy(attached)) {
            session.ownedTurnId = undefined;
          }
          const workspaceChanged =
            normalizeComparablePath(attached.session.workspaceRoot) !==
              normalizeComparablePath(previousWorkspaceRoot) ||
            nextWorkspaceBinding !== previousWorkspaceBinding;
          if (workspaceChanged && !session.closing) {
            const seq = (session.workspaceChangeSeq += 1);
            const catalog = await loadCatalogCoalesced(
              session.workspaceRoot,
              session.workspaceBinding,
            );
            if (
              !this.shuttingDown &&
              !session.closing &&
              this.sessions.get(sessionId) === session &&
              session.workspaceChangeSeq === seq
            ) {
              session.enabledSkillCatalog = catalog;
            }
          }
          if (!session.closing) {
            pendingInteractions[index] = {
              sessionId,
              session,
              snapshot: attached.snapshot as DaemonSnapshotLike | undefined,
            };
          }
        } catch (error) {
          if (restoredOnDaemon && client.isConnected()) {
            await client
              .call(SESSION_DETACH, { sessionId, closeIfUnattached: true })
              .catch(() => {});
          }
          console.error(
            `[acp-server] Failed to reattach session ${sessionId} after reconnect:`,
            error,
          );
          if (session.waiter) {
            session.waiter.reject(error);
            session.waiter = undefined;
          }
          // Only forget the session when the connection is still live and reattach itself was
          // rejected; a mid-reattach socket drop keeps `needsReattach = true` for the next retry.
          if (!session.closing && client.isConnected()) {
            this.sessions.delete(sessionId);
            this.onSessionDropped?.(sessionId);
          }
        }
      }
    };

    const workerCount = Math.min(REATTACH_CONCURRENCY, candidates.length);
    await Promise.all(Array.from({ length: workerCount }, () => worker()));

    if (!client.isConnected()) {
      return;
    }
    for (const item of pendingInteractions) {
      if (
        item &&
        !item.session.closing &&
        !item.session.needsReattach &&
        this.sessions.get(item.sessionId) === item.session
      ) {
        this.inspectSnapshotInteractions(item.session, item.snapshot);
      }
    }
  }

  private handleDisconnect(error: Error): void {
    for (const session of this.sessions.values()) {
      session.needsReattach = true;
      session.seenApprovalRequestIds.clear();
      session.seenQuestionRequestIds.clear();
      session.seenTrustRequestIds.clear();
      if (session.waiter) {
        if (this.shuttingDown) {
          session.waiter.resolve("cancelled");
        } else {
          session.waiter.reject(error);
        }
        session.waiter = undefined;
      }
    }
  }
}
