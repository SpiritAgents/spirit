import path from "node:path";

import { parseModelRef } from "@spiritagent/config";
import type {
  SpiritBackgroundSessionRequest,
  SpiritBackgroundSessionResult,
  SpiritHostBackground,
} from "@spiritagent/extension-sdk";
import { normalizeEffortToken } from "@spiritagent/provider";
import { assertSessionId } from "@spiritagent/sessions/session-id";

import type { SessionLifecycleEvent, SessionManager } from "./session-manager.js";

const MAX_INTERACTIONS = 200;

export interface BackgroundSessionHost {
  sessions: Pick<
    SessionManager,
    | "createSession"
    | "watchSessionLifecycle"
    | "submitUserTurn"
    | "replyPendingApproval"
    | "replyPendingQuestions"
    | "runSessionStart"
  >;
  exists(sessionId: string): boolean;
  hasPendingWork?(sessionId: string): boolean;
  release(sessionId: string, cancelled: boolean): Promise<void>;
  keepAlive(): () => void;
  changed(sessionId: string, running: boolean): void;
}

interface PendingSession {
  bypass: boolean;
  blocked: boolean;
  phase: "turn" | "draining" | "interactive";
  mcpGrants: Map<string, string>;
  block(): void;
  releaseWhenIdle?: () => void;
}

function readOrigin(origin: SpiritBackgroundSessionRequest["origin"]) {
  if (origin === undefined) return undefined;
  if (!origin || typeof origin !== "object" || Array.isArray(origin)) {
    throw new Error("Invalid background session origin.");
  }
  const result: NonNullable<SpiritBackgroundSessionRequest["origin"]> = {};
  for (const key of ["automationId", "automationRunId", "sourceSessionId"] as const) {
    const value = origin[key];
    if (value === undefined) continue;
    if (typeof value !== "string" || !value.trim()) {
      throw new Error("Invalid background session origin.");
    }
    result[key] = value.trim();
  }
  return Object.keys(result).length ? result : undefined;
}

function failure(error: unknown): SpiritBackgroundSessionResult {
  return { status: "failed", error: error instanceof Error ? error.message : String(error) };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
}

/** One non-interactive turn per new session, using the same scheduler and journal as client turns. */
export class BackgroundSessions implements SpiritHostBackground {
  private readonly active = new Map<string, PendingSession>();
  private readonly shutdownController = new AbortController();
  private readonly pending = new Set<Promise<unknown>>();

  constructor(private readonly host: BackgroundSessionHost) {}

  has(sessionId: string): boolean {
    const session = this.active.get(sessionId);
    return !!session && session.phase !== "interactive";
  }

  /** Includes sessions whose runtime is still being built. */
  ids(): string[] {
    return [...this.active.keys()].filter((id) => this.has(id));
  }

  /** A queued client prompt can start while detached work is still draining. */
  takeOver(sessionId: string): boolean {
    const session = this.active.get(sessionId);
    if (session?.phase !== "draining") return false;
    session.phase = "interactive";
    session.mcpGrants.clear();
    return true;
  }

  setApprovalLevel(
    sessionId: string,
    level: SpiritBackgroundSessionRequest["approvalLevel"],
  ): void {
    const session = this.active.get(sessionId);
    if (!session) return;
    session.bypass = level === "bypass-approval";
    if (!session.bypass) session.mcpGrants.clear();
  }

  mcpGrants(sessionId: string): Map<string, string> | undefined {
    const session = this.active.get(sessionId);
    return session?.bypass ? session.mcpGrants : undefined;
  }

  afterPoll(sessionId: string): void {
    const session = this.active.get(sessionId);
    if (session?.releaseWhenIdle && !this.host.hasPendingWork?.(sessionId)) {
      session.releaseWhenIdle();
    }
  }

  trustDecision(sessionId: string): "allowOnce" | "deny" | undefined {
    const session = this.active.get(sessionId);
    if (!session) return undefined;
    if (session.bypass) return "allowOnce";
    session.block();
    return "deny";
  }

  keepAlive(): () => void {
    this.shutdownController.signal.throwIfAborted();
    return this.host.keepAlive();
  }

  async shutdown(): Promise<void> {
    this.shutdownController.abort();
    await Promise.allSettled(this.pending);
  }

  async start(request: SpiritBackgroundSessionRequest) {
    const id = assertSessionId(request.sessionId);
    const origin = readOrigin(request.origin);
    const modelRef = parseModelRef(request.modelRef);
    const effort = normalizeEffortToken(request.effort);
    if (
      !modelRef ||
      !path.isAbsolute(request.workspaceRoot) ||
      !request.prompt.trim() ||
      !request.title.trim() ||
      (request.effort !== undefined && !effort) ||
      (request.sessionKind !== undefined &&
        request.sessionKind !== "automation" &&
        request.sessionKind !== "default") ||
      (request.approvalLevel !== undefined &&
        request.approvalLevel !== "default" &&
        request.approvalLevel !== "bypass-approval")
    ) {
      throw new Error("Invalid background session request.");
    }
    if (this.active.has(id) || this.host.exists(id))
      throw new Error("A background session requires a fresh session ID.");
    const signal = request.signal
      ? AbortSignal.any([request.signal, this.shutdownController.signal])
      : this.shutdownController.signal;
    signal.throwIfAborted();
    const release = this.keepAlive();
    const { sessions } = this.host;
    let created = false;
    let rounds = 0;
    const completion = deferred<SpiritBackgroundSessionResult>();
    const result = deferred<SpiritBackgroundSessionResult>();
    const drain = deferred<boolean>();
    const finish = (outcome: SpiritBackgroundSessionResult) => {
      completion.resolve(outcome);
      if (outcome.status !== "completed") drain.resolve(true);
    };
    const state: PendingSession = {
      bypass: request.approvalLevel === "bypass-approval",
      blocked: false,
      phase: "turn",
      mcpGrants: new Map(),
      block() {
        state.blocked = true;
        finish({ status: "blocked" });
      },
    };
    this.active.set(id, state);
    const cancel = () => finish(failure("Background session cancelled."));
    const onEvent = (event: SessionLifecycleEvent) => {
      if (event.kind === "closed") {
        finish(failure("Background session closed before completion."));
      } else if (state.blocked || signal.aborted || state.phase === "interactive") {
        return;
      } else if (event.kind === "turn-finished") {
        state.phase = "draining";
        if (event.stopReason === "completed") {
          finish({
            status: "completed",
            finalReply: event.result?.kind === "completed" ? event.result.assistantText : "",
          });
        } else {
          finish(
            failure(
              event.result?.kind === "failed"
                ? event.result.error
                : "Background session cancelled.",
            ),
          );
        }
      } else if (
        !state.bypass ||
        (event.kind === "approval-requested" && event.requireConfirmation)
      ) {
        state.block();
      } else if (++rounds > MAX_INTERACTIONS) {
        finish(failure("Background session exceeded the interaction limit."));
      } else {
        const reply =
          event.kind === "approval-requested"
            ? sessions.replyPendingApproval(
                event.sessionId ?? id,
                { kind: "allow" },
                event.requestId,
              )
            : sessions.replyPendingQuestions(
                event.sessionId ?? id,
                { status: "skipped" },
                event.requestId,
              );
        void reply.catch((error: unknown) => finish(failure(error)));
      }
    };
    const unsubscribe = sessions.watchSessionLifecycle(id, onEvent);
    signal.addEventListener("abort", cancel, { once: true });

    const submit = async () => {
      await sessions.createSession({
        sessionId: id,
        hostKind: "cli",
        requireConfiguredModel: true,
        sessionKind: request.sessionKind ?? "default",
        title: request.title,
        workspaceRoot: request.workspaceRoot,
        modelRef,
        ...(effort ? { effort } : {}),
        ...(origin ? { origin } : {}),
        approvalLevel: request.approvalLevel ?? "default",
      });
      created = true;
      signal.throwIfAborted();
      await sessions.runSessionStart(id, "startup");
      signal.throwIfAborted();
      if (state.blocked) return;
      await sessions.submitUserTurn(id, {
        text: request.prompt,
        ...(request.displayPrompt ? { displayText: request.displayPrompt } : {}),
      });
      this.host.changed(id, true);
    };

    // Expose submission errors to the caller, and a separate result promise for the eventual turn.
    const accepted = submit();
    const lifetime = accepted
      .then(() => completion.promise, failure)
      .then(async (outcome) => {
        try {
          let cancelled = outcome.status !== "completed" || signal.aborted;
          // The caller awaits one turn. Detached work, its notifications and any wake-up
          // turns still need the policy, the pump and the daemon lease until they settle.
          if (!cancelled && this.host.hasPendingWork?.(id)) {
            state.releaseWhenIdle = () => drain.resolve(false);
            result.resolve(outcome);
            cancelled = await drain.promise;
          }
          signal.removeEventListener("abort", cancel);
          unsubscribe();
          state.mcpGrants.clear();
          if (created) {
            if (state.phase !== "interactive") {
              await this.host.release(id, cancelled);
            }
            this.host.changed(id, false);
          }
          result.resolve(outcome);
        } catch (error) {
          result.resolve(failure(error));
        } finally {
          this.active.delete(id);
          release();
        }
      });
    this.pending.add(lifetime);
    void lifetime.finally(() => this.pending.delete(lifetime));
    try {
      await accepted;
    } catch (error) {
      await lifetime;
      throw error;
    }
    return { result: result.promise };
  }
}
