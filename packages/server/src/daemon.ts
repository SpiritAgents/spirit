import { randomUUID } from "node:crypto";

import { loadOrCreateToken } from "./auth-token.js";
import { DaemonConnectionRegistry } from "./daemon/connection-registry.js";
import { startDaemonHttpServer } from "./daemon/http-transport.js";
import { IdleExitController } from "./daemon/idle-exit.js";
import { createRpcFrameHandler } from "./daemon/rpc-dispatcher.js";
import { ExtensionHostBridge } from "./extension-host-bridge.js";
import { DaemonExtensionRuntime } from "./extension-runtime.js";
import { HostService } from "./host-service.js";
import {
  registerInstance,
  unregisterInstance,
  type ServerInstanceRecord,
} from "./instance-registry.js";
import {
  PROVIDER_CHANGED,
  RUNTIME_EVENT,
  SESSION_BACKGROUND_CHANGED,
  SESSION_DESKTOP_TIMELINE_UPDATED,
  SESSION_EXTENSION_UI_REQUESTED,
  SESSION_FILE_CHANGED,
  SESSION_SNAPSHOT,
  SESSION_SUBAGENT_EVENTS,
  SESSION_TITLE_UPDATED,
  SESSION_COMPOSER_PREDICTION,
  SESSION_TURN_FINISHED,
  SESSION_USER_TURN_SUBMITTED,
  SESSION_WORKSPACE_CHANGED,
  WORKSPACES_CHANGED,
  WORKSPACE_TRUST_REQUESTED,
} from "./protocol/index.js";
import { DaemonProviderRuntime } from "./provider-runtime.js";
import { SessionManager } from "./session-manager.js";
import { streamLog } from "./stream-log.js";
import type { WebSocketConnection } from "./ws/websocket-server.js";

/** After the last client disconnects, wait this long before exiting (multi-host handoff). */
export const DEFAULT_IDLE_EXIT_GRACE_MS = 2_500;

function safeStderrLog(message: string): void {
  try {
    console.error(message);
  } catch {
    // Parent host may die first and break the forwarded stderr pipe (EPIPE).
  }
}

export interface DaemonOptions {
  /** Bind hostname; defaults to loopback. Pass 0.0.0.0 only for explicit remote access. */
  host?: string;
  /** 0 lets the OS pick a free port (default). */
  port?: number;
  dataDir: string;
  version: string;
  log?: (message: string) => void;
  /**
   * Idle-exit grace after the last client disconnects.
   * - number: wait that many ms then close (default {@link DEFAULT_IDLE_EXIT_GRACE_MS})
   * - null: never auto-exit (tests / keep-alive)
   * Startup with zero clients never schedules idle-exit; only a drop from N≥1 → 0 does.
   */
  idleExitGraceMs?: number | null;
  /** Called after an idle-exit `close()` finishes (e.g. `process.exit(0)` in the serve entry). */
  onIdleExit?: () => void;
  /** Optional override for the persistent DaemonExtensionRuntime (primarily for tests). */
  extensionRuntime?: DaemonExtensionRuntime;
  /** Optional override for the persistent DaemonProviderRuntime (primarily for tests). */
  providerRuntime?: DaemonProviderRuntime;
}

export interface RunningDaemon {
  readonly instanceId: string;
  readonly host: string;
  readonly port: number;
  readonly pid: number;
  readonly startedAt: string;
  readonly url: string;
  close(): Promise<void>;
}

export async function startDaemon(options: DaemonOptions): Promise<RunningDaemon> {
  const host = options.host?.trim() || "127.0.0.1";
  const requestedPort = options.port ?? 0;
  const dataDir = options.dataDir;
  const version = options.version;
  const log = options.log ?? safeStderrLog;
  const idleExitGraceMs =
    options.idleExitGraceMs === undefined ? DEFAULT_IDLE_EXIT_GRACE_MS : options.idleExitGraceMs;

  // Ensure the home-level token exists before the first handshake arrives.
  await loadOrCreateToken(dataDir);

  const instanceId = randomUUID();
  const startedAt = new Date().toISOString();
  const registry = new DaemonConnectionRegistry();
  let closed = false;
  let closeDaemon: () => Promise<void> = async () => {};

  const idleExit = new IdleExitController({
    graceMs: idleExitGraceMs,
    hasActiveConnections: () => registry.size > 0,
    log,
    onTrigger: () => {
      void closeDaemon().then(() => {
        options.onIdleExit?.();
      });
    },
  });

  const extensionRuntime =
    options.extensionRuntime ??
    options.providerRuntime?.extensionRuntime ??
    new DaemonExtensionRuntime({ spiritDataDir: dataDir });
  const extensionHostBridge = new ExtensionHostBridge(log);
  const providerRuntime =
    options.providerRuntime ??
    new DaemonProviderRuntime({
      spiritDataDir: dataDir,
      extensionRuntime,
      log,
      extensionHost: extensionHostBridge.createUnboundHostProxy(),
    });

  const sessionManager = new SessionManager(dataDir, {
    keepAlive: () => idleExit.keepAlive(),
    onBackgroundSessionChanged: (sessionId, running) => {
      registry.broadcastAll(SESSION_BACKGROUND_CHANGED, { sessionId, running });
    },
    broadcastRuntimeEvent: (sessionId, event, presentationSequence) => {
      registry.broadcastToSession(sessionId, RUNTIME_EVENT, {
        sessionId,
        event,
        presentationSequence,
      });
    },
    broadcastSubagentEvents: (sessionId, drains) => {
      registry.broadcastToSession(sessionId, SESSION_SUBAGENT_EVENTS, { sessionId, drains });
    },
    broadcastUserTurnSubmitted: (sessionId, turn, presentationSequence, sender) => {
      registry.broadcastToSession(sessionId, SESSION_USER_TURN_SUBMITTED, {
        sessionId,
        text: turn.displayText ?? turn.text,
        ...(sender ? { sender } : {}),
        ...(turn.inTurn ? { inTurn: true } : {}),
        presentationSequence,
        ...(turn.clientTurnId ? { clientTurnId: turn.clientTurnId } : {}),
        ...(turn.explicitWorkspaceFiles.length > 0
          ? { explicitWorkspaceFiles: turn.explicitWorkspaceFiles }
          : {}),
      });
    },
    broadcastComposerPrediction: (sessionId, prediction) => {
      registry.broadcastToSession(sessionId, SESSION_COMPOSER_PREDICTION, {
        sessionId,
        prediction,
      });
    },
    broadcastTurnFinished: (sessionId, stopReason, result, clientTurnId, options) => {
      registry.broadcastToSession(sessionId, SESSION_TURN_FINISHED, {
        sessionId,
        stopReason,
        ...(result ? { result } : {}),
        ...(clientTurnId ? { clientTurnId } : {}),
        ...(options?.queued ? { queued: true } : {}),
      });
    },
    hasSnapshotSubscribers: (sessionId) => registry.hasSessionSubscribers(sessionId),
    broadcastSnapshot: (sessionId, snapshot) => {
      registry.broadcastToSession(sessionId, SESSION_SNAPSHOT, { sessionId, snapshot });
    },
    broadcastTrustRequest: (sessionId, requestId, request) =>
      registry.broadcastToSession(sessionId, WORKSPACE_TRUST_REQUESTED, {
        sessionId,
        requestId,
        request,
      }) > 0,
    broadcastExtensionUiRequested: (sessionId, request) => {
      registry.broadcastToSession(sessionId, SESSION_EXTENSION_UI_REQUESTED, {
        sessionId,
        ...request,
      });
    },
    broadcastFileChange: (sessionId, change) => {
      registry.broadcastToSession(sessionId, SESSION_FILE_CHANGED, { sessionId, change });
    },
    broadcastDesktopTimelineUpdated: (sessionId, revision, reset) => {
      registry.broadcastToSession(sessionId, SESSION_DESKTOP_TIMELINE_UPDATED, {
        sessionId,
        ...(reset ? { reset } : {}),
        revision,
      });
    },
    broadcastTitleUpdated: (sessionId, title, titleSource) => {
      registry.broadcastToSession(sessionId, SESSION_TITLE_UPDATED, {
        sessionId,
        title,
        ...(titleSource ? { titleSource } : {}),
      });
    },
    broadcastSessionWorkspaceChanged: (params) => {
      if (params.sessionKind === "subagent") {
        return;
      }
      registry.broadcastAll(SESSION_WORKSPACE_CHANGED, params);
    },
    broadcastWorkspacesChanged: (workspaces) => {
      registry.broadcastAll(WORKSPACES_CHANGED, { workspaces });
    },
    extensionRuntime,
    providerRuntime,
    extensionHostBridge,
    log,
  });

  void sessionManager.collectAbandonedDrafts().then(
    (collected) => {
      if (collected > 0) log(`[spirit-server] removed ${collected} abandoned draft session(s)`);
    },
    (error: unknown) => {
      log(
        `[spirit-server] abandoned draft cleanup failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    },
  );

  const unsubscribeCatalogChanged = providerRuntime.onCatalogChanged((event) => {
    if (closed) {
      return;
    }
    void sessionManager
      .refreshExtensions(event.instanceId)
      .catch((error: unknown) => {
        if (!closed) {
          log(
            `[spirit-server] session refresh after catalog update failed: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      })
      .finally(() => {
        if (!closed) {
          registry.broadcastAll(PROVIDER_CHANGED, {
            reason: "catalog",
            instanceId: event.instanceId,
          });
        }
      });
  });

  const startupExtensionsPromise = sessionManager
    .startExtensions()
    .then(() => {
      if (closed) {
        return;
      }
      providerRuntime.scheduleConfiguredCatalogRefresh(Date.parse(startedAt));
      providerRuntime.startPeriodicCatalogRefresh();
    })
    .catch((error: unknown) => {
      if (!closed) {
        log(
          `[spirit-server] hosted MCP servers unavailable: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    });

  const hostService = new HostService(
    dataDir,
    sessionManager,
    (method, params) => registry.broadcastAll(method, params),
    { extensionRuntime, extensionHostBridge },
  );
  await hostService.initializeRemoteControl();

  const onClientGone = (conn: WebSocketConnection): void => {
    if (closed) {
      return;
    }
    const state = registry.getClientState(conn);
    if (state?.extensionHostClientId) {
      extensionHostBridge.detachClient(state.extensionHostClientId, state.extensionHostChannel);
      delete state.extensionHostClientId;
      delete state.extensionHostChannel;
    }
    const attached = state?.attachedSessionIds;
    if (attached && attached.size > 0) {
      for (const sessionId of attached) {
        registry.untrackAttachment(conn, sessionId);
        void sessionManager.detachSession(registry.resolveClientId(state), sessionId);
      }
      attached.clear();
    }
    if (state?.clientId?.trim()) {
      void hostService.cancelRemoteControlOwner(state.clientId.trim());
    }
    registry.deleteClientState(conn);
    log(`[spirit-server] client disconnected (${registry.size} remaining)`);
    if (registry.size > 0) {
      return;
    }
    // Nobody left to answer: release parked approvals / questions / trust.
    sessionManager.handleNoClientsRemaining();
    idleExit.schedule();
  };

  const handleRpc = createRpcFrameHandler({
    instanceId,
    version,
    startedAt,
    dataDir,
    registry,
    sessionManager,
    hostService,
    providerRuntime,
    extensionHostBridge,
  });

  const { httpServer, port } = await startDaemonHttpServer({
    host,
    requestedPort,
    dataDir,
    instanceId,
    version,
    registry,
    onClientConnected: () => idleExit.cancel(),
    onClientGone,
    onMessage: handleRpc,
  });

  const record: ServerInstanceRecord = {
    instanceId,
    pid: process.pid,
    host,
    port,
    startedAt,
    version,
  };
  await registerInstance(dataDir, record);

  closeDaemon = async (): Promise<void> => {
    if (closed) {
      return;
    }
    closed = true;
    unsubscribeCatalogChanged();
    idleExit.markClosed();
    await sessionManager.shutdown();
    await startupExtensionsPromise;
    await providerRuntime.dispose();
    await extensionRuntime.dispose();
    extensionHostBridge.dispose();
    registry.closeAll(1001, "server shutting down");
    await new Promise<void>((resolve) => {
      httpServer.close(() => resolve());
      httpServer.closeAllConnections();
    });
    await unregisterInstance(dataDir, instanceId);
    // The CLI exits immediately after close. Give pending writes a bounded chance to finish.
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        streamLog(dataDir).flush(),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, 1_000);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  };

  log(
    `[spirit-server] listening on ws://${host}:${port} (instance ${instanceId}, pid ${process.pid})`,
  );

  return {
    instanceId,
    host,
    port,
    pid: process.pid,
    startedAt,
    url: `ws://${host}:${port}`,
    close: () => closeDaemon(),
  };
}
