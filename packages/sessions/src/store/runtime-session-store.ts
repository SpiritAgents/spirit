import type { AgentMode, ChatArchive, SubagentSessionOrigin } from "@spiritagent/agent-core";
import type { WorkLocationKind } from "@spiritagent/api/work-location";
import type { ModelRef } from "@spiritagent/config";

import type { RuntimePresentationState } from "../runtime-presentation.js";
import { openSessionStore, type SessionStore } from "./session-store.js";

export interface RuntimeSessionState {
  sessionId: string;
  workspaceRoot: string;
  agentMode: AgentMode;
  modelRef?: ModelRef;
  title?: string;
  conversationKey?: string;
  sessionKind?: "default" | "dream-collector" | "subagent";
  subagentOrigin?: SubagentSessionOrigin;
  workLocation?: WorkLocationKind;
  worktreePath?: string;
  worktreeBranch?: string;
  activePlanPath?: string;
  initialized: boolean;
  archive: ChatArchive;
  presentation?: RuntimePresentationState;
}

/** A runtime's durable state in the session database. */
export class RuntimeSessionStore {
  private readonly store: SessionStore;

  constructor(
    spiritDataDir: string,
    private readonly sessionId: string,
  ) {
    this.store = openSessionStore(spiritDataDir);
  }

  read(): RuntimeSessionState | undefined {
    const session = this.store.getSession(this.sessionId);
    if (!session) {
      return undefined;
    }
    const sessionKind =
      session.kind === "subagent" || session.kind === "dream-collector" ? session.kind : undefined;
    return {
      sessionId: session.id,
      workspaceRoot: session.workspaceRoot,
      agentMode: session.agentMode,
      ...(session.modelRef ? { modelRef: session.modelRef } : {}),
      ...(session.title ? { title: session.title } : {}),
      ...(session.conversationKey ? { conversationKey: session.conversationKey } : {}),
      ...(sessionKind ? { sessionKind } : {}),
      ...(session.origin?.subagentOrigin ? { subagentOrigin: session.origin.subagentOrigin } : {}),
      ...(session.workLocation ? { workLocation: session.workLocation } : {}),
      ...(session.worktreePath ? { worktreePath: session.worktreePath } : {}),
      ...(session.worktreeBranch ? { worktreeBranch: session.worktreeBranch } : {}),
      ...(session.activePlanPath ? { activePlanPath: session.activePlanPath } : {}),
      initialized: session.initialized,
      archive: this.store.readArchive(session.id),
      presentation: this.store.readPresentation(session.id),
    };
  }

  /** Persists the state in one transaction, writing only what changed since the last save. */
  save(state: RuntimeSessionState): void {
    this.store.transaction(() => {
      const existing = this.store.getSession(this.sessionId);
      if (!existing) {
        this.store.createSession({ id: this.sessionId, workspaceRoot: state.workspaceRoot });
      }
      this.store.updateSession(this.sessionId, {
        kind: state.sessionKind ?? existing?.kind ?? "default",
        workspaceRoot: state.workspaceRoot,
        agentMode: state.agentMode,
        modelRef: state.modelRef,
        title: state.title,
        conversationKey: state.conversationKey,
        workLocation: state.workLocation,
        worktreePath: state.worktreePath,
        worktreeBranch: state.worktreeBranch,
        activePlanPath: state.activePlanPath ?? null,
        initialized: state.initialized,
        ...(state.subagentOrigin
          ? { origin: { ...existing?.origin, subagentOrigin: state.subagentOrigin } }
          : {}),
      });
      this.store.saveArchive(this.sessionId, state.archive);
      if (state.presentation) {
        this.store.savePresentation(this.sessionId, state.presentation);
      }
    });
  }
}
