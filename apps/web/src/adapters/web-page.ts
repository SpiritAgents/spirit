import type { DesktopSnapshot, PageDraft, PageState, PageView } from "@spiritagent/api/types";

import { readStorageItem, removeStorageItem, writeStorageItem } from "@/lib/safe-storage";

const TOOL_TABS_WINDOW_STORAGE_KEY = "spirit-tool-tabs-window";

function randomId(): string {
  // `crypto.randomUUID` is missing on pages served over plain HTTP from another device.
  return [...crypto.getRandomValues(new Uint8Array(16))]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

/**
 * The owner of this page's tool tabs, kept across reloads. While the page is visible its ID is
 * not in the session storage, so a duplicated browser tab gets an ID of its own. A copy of a
 * hidden tab learns from the original that the ID is taken; `onTaken` then receives a new one.
 */
function claimToolTabsWindowId(onTaken: (windowId: string) => void): string {
  const windowId = readStorageItem(TOOL_TABS_WINDOW_STORAGE_KEY, "sessionStorage");
  removeStorageItem(TOOL_TABS_WINDOW_STORAGE_KEY, "sessionStorage");
  let claimed = windowId ?? randomId();
  if (typeof BroadcastChannel !== "undefined") {
    const claim = randomId();
    const channel = new BroadcastChannel(TOOL_TABS_WINDOW_STORAGE_KEY);
    channel.onmessage = ({
      data,
    }: MessageEvent<{ windowId: string; claim?: string; takenFrom?: string }>) => {
      if (data.windowId !== claimed) return;
      if (data.claim) {
        // oxlint-disable-next-line unicorn/require-post-message-target-origin -- A BroadcastChannel has no target origin.
        channel.postMessage({ windowId: claimed, takenFrom: data.claim });
      } else if (data.takenFrom === claim) {
        claimed = randomId();
        onTaken(claimed);
      }
    };
    if (windowId) {
      // oxlint-disable-next-line unicorn/require-post-message-target-origin -- A BroadcastChannel has no target origin.
      channel.postMessage({ windowId, claim });
    }
  }
  const update = (release: boolean) => {
    if (release) writeStorageItem(TOOL_TABS_WINDOW_STORAGE_KEY, claimed, "sessionStorage");
    else removeStorageItem(TOOL_TABS_WINDOW_STORAGE_KEY, "sessionStorage");
  };
  // Mobile browsers can discard a hidden page without `pagehide`.
  document.addEventListener("visibilitychange", () =>
    update(document.visibilityState === "hidden"),
  );
  window.addEventListener("pagehide", () => update(true));
  window.addEventListener("pageshow", () => update(false));
  return claimed;
}

export function pageDraft({
  workspaceRoot,
  workspaceBinding,
  config,
  conversation,
  git,
}: DesktopSnapshot): PageDraft {
  const { selectedBranch } = git;
  return {
    workspaceRoot,
    workspaceBinding,
    activeModel: config.activeModel,
    approvalLevel: conversation.approvalLevel,
    workLocation: git.workLocation ?? "local",
    ...(selectedBranch && selectedBranch !== git.branch ? { gitBranch: selectedBranch } : {}),
  };
}

export function samePageView(left: PageView, right: PageView): boolean {
  return (
    left.sessionId === right.sessionId &&
    left.subagentToolCallId === right.subagentToolCallId &&
    left.paneSessionIds.length === right.paneSessionIds.length &&
    left.paneSessionIds.every((sessionId, index) => sessionId === right.paneSessionIds[index])
  );
}

/** The part of the view a request sets. A navigation replaces every earlier one. */
export type PageMove = "session" | "panes" | "subagent";

/** A request with the view it was sent from. */
export interface PageRequest {
  readonly order: number;
  readonly move?: PageMove;
  readonly state: PageState;
}

/**
 * What this page shows. The page owns it and sends it with every request, so nothing another
 * page opens can change it. Commands that move the page answer with the view they left.
 */
export class WebPage {
  private current: PageState;
  private lastOrder = 0;
  private lastNavigation = 0;
  /** Request that last changed each part of the view. */
  private readonly changedBy = { session: 0, panes: 0, subagent: 0 };

  /** `onWindowChange` is called when the tool tabs turn out to belong to another page. */
  constructor(onWindowChange: () => void) {
    this.current = {
      pageId: randomId(),
      windowId: claimToolTabsWindowId((windowId) => {
        this.current = { ...this.current, windowId, revision: this.current.revision + 1 };
        onWindowChange();
      }),
      revision: 0,
      view: { sessionId: "", paneSessionIds: [] },
    };
  }

  get state(): PageState {
    return this.current;
  }

  beginRequest(move?: PageMove): PageRequest {
    const order = ++this.lastOrder;
    if (move === "session") this.lastNavigation = order;
    return { order, move, state: this.current };
  }

  /**
   * Applies what a request changed, unless a later one already decided it. The part a request
   * sets counts even when it equals the view it was sent from: an earlier answer may have
   * changed that part since, or may still do so.
   */
  applyAnswer({ order, move, state: sent }: PageRequest, answered: PageView): void {
    const next = { ...this.current.view };
    if (
      answered.sessionId !== sent.view.sessionId &&
      order >= this.lastNavigation &&
      order > this.changedBy.session
    ) {
      this.changedBy.session = order;
      next.sessionId = answered.sessionId;
      next.subagentToolCallId = undefined;
    }
    if (
      (move === "subagent" || answered.subagentToolCallId !== sent.view.subagentToolCallId) &&
      answered.sessionId === next.sessionId &&
      order > this.changedBy.subagent
    ) {
      this.changedBy.subagent = order;
      next.subagentToolCallId = answered.subagentToolCallId;
    }
    if (
      (move === "panes" ||
        !samePageView(
          { sessionId: "", paneSessionIds: answered.paneSessionIds },
          { sessionId: "", paneSessionIds: sent.view.paneSessionIds },
        )) &&
      order > this.changedBy.panes
    ) {
      this.changedBy.panes = order;
      next.paneSessionIds = answered.paneSessionIds;
    }
    if (!samePageView(next, this.current.view)) {
      const { draft, ...state } = this.current;
      this.current = {
        ...state,
        revision: state.revision + 1,
        view: next,
        ...(draft && next.sessionId === state.view.sessionId ? { draft } : {}),
      };
    }
  }

  /** Remembers what the host needs to restore the session while it is empty. */
  noteSnapshot(snapshot: DesktopSnapshot): void {
    if (snapshot.activeSession?.sessionId !== this.current.view.sessionId) return;
    const { draft: _previous, ...state } = this.current;
    const isEmpty = snapshot.conversation.messages.length === 0;
    this.current = isEmpty ? { ...state, draft: pageDraft(snapshot) } : state;
  }

  /** The session has messages now, so the host has stored it. */
  noteStored(): void {
    const { draft: _previous, ...state } = this.current;
    this.current = state;
  }

  /** Takes the view the host streams; it differs when a session of the view no longer exists. */
  acceptStreamed(revision: number, view: PageView): boolean {
    if (revision !== this.current.revision) return false;
    if (!samePageView(view, this.current.view)) {
      this.current = { ...this.current, view };
    }
    return true;
  }
}
