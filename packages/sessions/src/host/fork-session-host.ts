import type { ChatArchive } from "@spiritagent/agent-core";
import type { StoredSessionImport } from "@spiritagent/api/stored-sessions";

import i18n from "@spiritagent/i18n/host";
import type { ForkSessionRequest } from "@spiritagent/api/types";
import type { DesktopSnapshot } from "@spiritagent/api/types";
import { normalizeTimelineSnapshotForPersistence } from "./chat-schema.js";
import type { RemoteDesktopRuntime } from "./remote-runtime.js";
import { isSessionBundleBusy, type SessionBundle } from "./session-bundle.js";
import type { SessionActivationContext } from "./session-activation.js";
import {
  ensureStoredSessionBundleRegistered,
  finishSessionActivationCommand,
} from "./session-activation.js";
import {
  buildArchiveAssistantAuxFromConversation,
  buildArchiveMessagesFromConversation,
  sanitizeConversationMessagesForPersistence,
} from "./sessions.js";
import {
  buildTruncatedChatArchiveForFork,
  deriveForkedSessionDisplayName,
  resolveForkAnchorIndex,
  truncateMessagesThroughIndex,
} from "./fork-session.js";
import { importDaemonSession, listSessionTodos, replaceSessionTodos } from "./daemon-sessions.js";

export interface ForkSessionHostContext extends SessionActivationContext {
  requireRuntime(): RemoteDesktopRuntime;
  isConversationBusy(): boolean;
  isActiveSessionReadOnly(): boolean;
  notifySessionListUpdated?(): void;
}

/** The source's archive as its runtime holds it, or as the bundle last saw it. */
export function sourceArchiveForFork(
  sourceBundle: SessionBundle,
  runtime: RemoteDesktopRuntime | undefined,
): ChatArchive {
  const sourceMessages = sourceBundle.messageTimeline.toMessages();
  const messages = buildArchiveMessagesFromConversation(sourceMessages);
  const assistantAux = buildArchiveAssistantAuxFromConversation(sourceMessages);
  if (runtime) {
    return { ...runtime.toArchive(messages, assistantAux), loopEnabled: sourceBundle.loopEnabled };
  }
  return {
    messages,
    assistantAux,
    llmHistory: sourceBundle.archiveHistory,
    subagentSessions: sourceBundle.archiveSubagentSessions ?? [],
    loopEnabled: sourceBundle.loopEnabled,
  };
}

/**
 * Stores a copy of `sourceBundle` cut off after the anchor message as a new session in the
 * daemon, todos included, and returns the copy's session ID.
 */
export async function importForkedSession(
  ctx: Pick<SessionActivationContext, "createMessageTimelineFromMessages">,
  input: {
    sourceBundle: SessionBundle;
    sourceArchive: ChatArchive;
    anchorIndex: number;
    title: string;
    kind?: StoredSessionImport["kind"];
    clientState?: StoredSessionImport["clientState"];
    sessionId?: string;
  },
): Promise<string> {
  const { sourceBundle } = input;
  const sourceMessages = sourceBundle.messageTimeline.toMessages();
  const truncatedMessages = sanitizeConversationMessagesForPersistence(
    truncateMessagesThroughIndex(sourceMessages, input.anchorIndex),
  ).map((message) => ({ ...message }));
  const imported = await importDaemonSession({
    workspaceRoot: sourceBundle.workspaceRoot,
    title: input.title,
    archive: buildTruncatedChatArchiveForFork(
      input.sourceArchive,
      sourceMessages,
      input.anchorIndex,
    ),
    desktopMessageTimeline: normalizeTimelineSnapshotForPersistence(
      ctx.createMessageTimelineFromMessages(truncatedMessages).snapshot(),
    ),
    sourceSessionId: sourceBundle.id,
    ...(input.kind ? { kind: input.kind } : {}),
    ...(input.clientState ? { clientState: input.clientState } : {}),
    ...(input.sessionId ? { sessionId: input.sessionId } : {}),
  });
  const todos = sourceBundle.storedInDaemon ? await listSessionTodos(sourceBundle.id) : [];
  if (todos.length > 0) {
    await replaceSessionTodos(imported.sessionId, todos);
  }
  return imported.sessionId;
}

export async function forkSessionCommand(
  ctx: ForkSessionHostContext,
  request: ForkSessionRequest,
): Promise<DesktopSnapshot> {
  return ctx.runSerialized(async () => {
    await ctx.ensureInitialized(undefined, { fastPath: true });
    ctx.clearSubagentViewerTarget();

    const targetSessionId = request.sessionId?.trim();
    const sourceBundle = targetSessionId
      ? ctx.sessionRegistry().get(targetSessionId)
      : ctx.sessionRegistry().getActive();
    if (!sourceBundle?.activeSession) {
      throw new Error(targetSessionId ? "Session not found." : i18n.t("error.hostNotInitialized"));
    }

    const isSourceForeground = ctx.sessionRegistry().getActive() === sourceBundle;
    if (
      sourceBundle.activeSession.readOnly ||
      (isSourceForeground && ctx.isActiveSessionReadOnly())
    ) {
      throw new Error(i18n.t("error.forkReadOnlySession"));
    }
    if (isSessionBundleBusy(sourceBundle) || (isSourceForeground && ctx.isConversationBusy())) {
      throw new Error(i18n.t("error.runtimeBusy"));
    }
    if (!Number.isFinite(request.messageId)) {
      throw new Error(i18n.t("error.invalidMessageId"));
    }

    const sourceMessages = sourceBundle.messageTimeline.toMessages();
    const anchorIndex = resolveForkAnchorIndex(
      sourceMessages,
      request.messageId,
      request.listIndex,
    );
    if (
      anchorIndex === null ||
      truncateMessagesThroughIndex(sourceMessages, anchorIndex).length === 0
    ) {
      throw new Error(i18n.t("error.forkInvalidAnchor"));
    }

    await ctx.runSessionEndForBundle?.(sourceBundle, "switch");
    await ctx.persistSessionBundle(sourceBundle);

    const forkDisplayName = deriveForkedSessionDisplayName(sourceBundle.activeSession.displayName);
    const forkSessionId = await importForkedSession(ctx, {
      sourceBundle,
      sourceArchive: sourceArchiveForFork(
        sourceBundle,
        isSourceForeground ? (sourceBundle.runtime ?? ctx.requireRuntime()) : sourceBundle.runtime,
      ),
      anchorIndex,
      title: forkDisplayName,
    });
    const forkBundle = await ensureStoredSessionBundleRegistered(ctx, forkSessionId);
    if (!forkBundle) {
      throw new Error(i18n.t("error.hostNotInitialized"));
    }
    forkBundle.activeModel = sourceBundle.activeModel;

    ctx.sessionRegistry().activate(forkBundle);
    await finishSessionActivationCommand(ctx, forkBundle, { sessionStartSource: "open" });

    ctx.notifySessionListUpdated?.();
    ctx.setLastRuntimeError("");
    ctx.scheduleSessionExtensionWarmup({
      type: "onSessionOpened",
      detail: { sessionId: forkBundle.id, displayName: forkDisplayName },
    });
    return ctx.buildSnapshot();
  });
}
