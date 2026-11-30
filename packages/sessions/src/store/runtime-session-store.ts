import type { AgentMode, ChatArchive } from "@spiritagent/agent-core";
import type { WorkLocationKind } from "@spiritagent/api/work-location";
import type { ModelRef } from "@spiritagent/config";

import type { RuntimePresentationState } from "../runtime-presentation.js";
import {
  openSessionStore,
  type SessionStore,
  type StoredSessionApprovalLevel,
  type StoredSessionKind,
  type StoredSessionOrigin,
} from "./session-store.js";

export interface RuntimeSessionState {
  sessionId: string;
  workspaceRoot: string;
  agentMode: AgentMode;
  modelRef?: ModelRef;
  title?: string;
  kind: StoredSessionKind;
  origin?: StoredSessionOrigin;
  approvalLevel?: StoredSessionApprovalLevel;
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
    return {
      sessionId: session.id,
      workspaceRoot: session.workspaceRoot,
      agentMode: session.agentMode,
      ...(session.modelRef ? { modelRef: session.modelRef } : {}),
      ...(session.title ? { title: session.title } : {}),
      kind: session.kind,
      ...(session.origin ? { origin: session.origin } : {}),
      ...(session.approvalLevel ? { approvalLevel: session.approvalLevel } : {}),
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
        this.store.createSession({
          id: this.sessionId,
          kind: state.kind,
          workspaceRoot: state.workspaceRoot,
        });
      }
      this.store.updateSession(this.sessionId, {
        kind: state.kind,
        workspaceRoot: state.workspaceRoot,
        agentMode: state.agentMode,
        modelRef: state.modelRef ?? null,
        title: state.title,
        origin: state.origin,
        approvalLevel: state.approvalLevel,
        workLocation: state.workLocation,
        worktreePath: state.worktreePath ?? null,
        worktreeBranch: state.worktreeBranch ?? null,
        activePlanPath: state.activePlanPath ?? null,
        initialized: state.initialized,
      });
      this.store.saveArchive(this.sessionId, state.archive);
      if (state.presentation) {
        this.store.savePresentation(this.sessionId, state.presentation);
      }
    });
  }
}
