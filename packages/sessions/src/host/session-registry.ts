import path from "node:path";

import type { StoredSessionKind } from "@spiritagent/api/stored-sessions";

import type { ConversationMessageSnapshot } from "@spiritagent/api/types";
import type { DesktopTimelineTurnSnapshot, DesktopMessageTimeline } from "./message-timeline.js";
import {
  createEmptySessionBundle,
  resetDraftBundle,
  sessionBundleFromRestored,
  type SessionBundle,
} from "./session-bundle.js";
import type { RestoredSessionState } from "./sessions.js";

const MAX_LOADED_BUNDLES = 8;

type CreateTimeline = (
  messages: ConversationMessageSnapshot[],
  timelineSnapshot?: DesktopTimelineTurnSnapshot[],
) => DesktopMessageTimeline;

function sameWorkspace(left: string, right: string): boolean {
  return path.resolve(left) === path.resolve(right);
}

/** Loaded sessions by session ID, one of which is in the foreground. */
export class SessionRegistry {
  private readonly bundles = new Map<string, SessionBundle>();
  private activeId: string | undefined;
  private readonly deletedIds = new Set<string>();
  /** Split-view pane sessions that must stay loaded even when over MAX_LOADED_BUNDLES. */
  private protectedSessionIds = new Set<string>();

  /** `onRelease` runs for every bundle the registry drops. */
  constructor(private readonly onRelease?: (bundle: SessionBundle) => void) {}

  hasActive(): boolean {
    return this.activeId !== undefined && this.bundles.has(this.activeId);
  }

  getActive(): SessionBundle | undefined {
    return this.activeId ? this.bundles.get(this.activeId) : undefined;
  }

  requireActive(): SessionBundle {
    const bundle = this.getActive();
    if (!bundle) {
      throw new Error("No active session.");
    }
    return bundle;
  }

  get(id: string): SessionBundle | undefined {
    return this.bundles.get(id);
  }

  activeSessionId(): string | undefined {
    return this.activeId;
  }

  /** Remembers a deleted session, so no view that still refers to it brings it back. */
  markDeleted(id: string): void {
    this.deletedIds.add(id);
  }

  isDeleted(id: string): boolean {
    return this.deletedIds.has(id);
  }

  setProtectedSessionIds(ids: Iterable<string>): void {
    this.protectedSessionIds = new Set(ids);
  }

  all(): Iterable<SessionBundle> {
    return this.bundles.values();
  }

  /** The foreground session, or a new empty one when nothing is in the foreground. */
  ensureDraft(workspaceRoot: string): SessionBundle {
    return this.getActive() ?? this.beginNewActive(workspaceRoot);
  }

  /** New empty foreground session; prior bundles (including busy runs) stay loaded. */
  beginNewActive(workspaceRoot: string): SessionBundle {
    const bundle = this.beginNewBackground(workspaceRoot);
    this.activeId = bundle.id;
    return bundle;
  }

  /**
   * New empty session without changing the foreground (remote web new thread). A workspace
   * has one reusable empty draft: asking again returns it instead of piling up drafts.
   */
  beginNewBackground(workspaceRoot: string): SessionBundle {
    return this.reuseDraft(
      (bundle) =>
        bundle.sessionKind === "default" &&
        !bundle.paneId &&
        !bundle.isPageSession &&
        sameWorkspace(bundle.workspaceRoot, workspaceRoot),
      workspaceRoot,
      {},
    );
  }

  /**
   * New empty session of a browser page. Only the page's own draft is reused: a draft shared
   * between pages would be reset under one of them. `id` restores a draft that is gone.
   */
  beginPageDraft(workspaceRoot: string, ownDraft?: SessionBundle, id?: string): SessionBundle {
    return this.reuseDraft((bundle) => bundle === ownDraft, workspaceRoot, {
      isPageSession: true,
      ...(id ? { id } : {}),
    });
  }

  /**
   * Empty session of a split pane, without changing the foreground. A pane has one draft.
   * `id` restores the ID a persisted layout refers to.
   */
  beginPaneSession(
    workspaceRoot: string,
    paneId: string,
    sessionKind: Extract<StoredSessionKind, "default" | "side-chat">,
    id?: string,
  ): SessionBundle {
    return this.reuseDraft(
      (bundle) => bundle.sessionKind === sessionKind && bundle.paneId === paneId,
      workspaceRoot,
      { paneId, sessionKind, ...(id && !this.bundles.has(id) ? { id } : {}) },
    );
  }

  private reuseDraft(
    matches: (bundle: SessionBundle) => boolean,
    workspaceRoot: string,
    options: Parameters<typeof createEmptySessionBundle>[1],
  ): SessionBundle {
    for (const bundle of this.bundles.values()) {
      if (bundle.draft && matches(bundle)) {
        resetDraftBundle(bundle);
        bundle.workspaceRoot = workspaceRoot;
        return bundle;
      }
    }
    this.evictIfNeeded();
    const bundle = createEmptySessionBundle(workspaceRoot, options);
    this.bundles.set(bundle.id, bundle);
    return bundle;
  }

  /** The side chat a split pane shows, if it is loaded. */
  findPaneSideChat(paneId: string): SessionBundle | undefined {
    for (const bundle of this.bundles.values()) {
      if (bundle.sessionKind === "side-chat" && bundle.paneId === paneId) {
        return bundle;
      }
    }
    return undefined;
  }

  setActive(id: string): SessionBundle {
    const bundle = this.bundles.get(id);
    if (!bundle) {
      throw new Error("Session does not exist or has been unloaded.");
    }
    return this.activate(bundle);
  }

  /** Switch foreground to an already-loaded bundle without reloading it. */
  activate(bundle: SessionBundle): SessionBundle {
    this.bundles.set(bundle.id, bundle);
    this.activeId = bundle.id;
    return bundle;
  }

  /** Registers a session loaded from the daemon; the foreground does not change. */
  registerRestored(
    workspaceRoot: string,
    restored: RestoredSessionState,
    createTimeline: CreateTimeline,
  ): SessionBundle {
    const id = restored.activeSession.sessionId;
    const existing = this.bundles.get(id);
    if (existing) {
      // Never clobber in-memory timeline while a runtime is still attached (incl. busy background runs).
      if (!existing.runtime) {
        const reloaded = sessionBundleFromRestored(workspaceRoot, restored, createTimeline);
        this.bundles.set(id, reloaded);
        return reloaded;
      }
      existing.workspaceRoot = workspaceRoot;
      return existing;
    }
    this.evictIfNeeded();
    const bundle = sessionBundleFromRestored(workspaceRoot, restored, createTimeline);
    this.bundles.set(id, bundle);
    return bundle;
  }

  /** Drops a bundle without releasing it; the caller owns what happens to its session. */
  remove(id: string): SessionBundle | undefined {
    const bundle = this.bundles.get(id);
    if (!bundle) {
      return undefined;
    }
    this.bundles.delete(id);
    if (this.activeId === id) {
      this.activeId = undefined;
    }
    return bundle;
  }

  isBundleBusy(bundle: SessionBundle): boolean {
    return bundle.runtime?.isBusy() === true;
  }

  clear(): void {
    this.releaseExcept(new Set());
  }

  private releaseExcept(kept: ReadonlySet<string>): void {
    this.activeId = undefined;
    for (const bundle of this.bundles.values()) {
      if (kept.has(bundle.id)) continue;
      this.bundles.delete(bundle.id);
      this.onRelease?.(bundle);
    }
  }

  /** Moves the foreground to another workspace; sessions that are still shown stay loaded. */
  clearForWorkspaceSwitch(workspaceRoot: string): SessionBundle {
    this.releaseExcept(this.protectedSessionIds);
    return this.ensureDraft(workspaceRoot);
  }

  private evictIfNeeded(): void {
    while (this.bundles.size >= MAX_LOADED_BUNDLES) {
      const evictable = [...this.bundles.values()].find(
        (bundle) =>
          bundle.id !== this.activeId &&
          !bundle.runtime?.isBusy() &&
          !this.protectedSessionIds.has(bundle.id),
      );
      if (!evictable) {
        return;
      }
      this.bundles.delete(evictable.id);
      this.onRelease?.(evictable);
    }
  }
}
