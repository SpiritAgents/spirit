import { useSyncExternalStore } from "react";
import type { SetStateAction } from "react";
import {
  emptySegments,
  normalizeComposerPlain,
  segmentsToPlainText,
  type RichSegment,
} from "@spiritagent/ui/composer";

type PaneDraft = {
  sessionId: string;
  hasDraft(): boolean;
  seed(segments: RichSegment[]): void;
};

export interface ComposerDraftStore {
  getSegments(): RichSegment[];
  getPlainText(): string;
  setSegments(next: SetStateAction<RichSegment[]>): void;
  subscribe(listener: () => void): () => void;
  trySeedPane(sessionId: string, segments: RichSegment[]): boolean;
  registerPane(pane: PaneDraft): () => void;
  getRegisteredPaneSessionIds(): readonly string[];
}

const EMPTY_SEGMENTS_SNAPSHOT: RichSegment[] = emptySegments();

/**
 * External store isolating foreground composer draft segments out of root `useDesktopRuntime` /
 * `App()` state so per-keystroke edits only re-render the subscribed composer view.
 */
export function createComposerDraftStore(
  initialSegments: RichSegment[] = emptySegments(),
): ComposerDraftStore {
  let segments = initialSegments;
  let plainTextCache: { segments: RichSegment[]; plain: string } | undefined;
  const listeners = new Set<() => void>();
  const panes = new Set<PaneDraft>();

  return {
    getSegments() {
      return segments;
    },
    getPlainText() {
      if (plainTextCache?.segments === segments) {
        return plainTextCache.plain;
      }
      const plain = normalizeComposerPlain(segmentsToPlainText(segments));
      plainTextCache = { segments, plain };
      return plain;
    },
    setSegments(next) {
      const resolved = typeof next === "function" ? next(segments) : next;
      if (resolved === segments) {
        return;
      }
      segments = resolved;
      plainTextCache = undefined;
      for (const listener of listeners) {
        listener();
      }
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    trySeedPane(sessionId, segments) {
      // Mounted panes may have edits that have not reached storage yet.
      const targets = [...panes].filter((pane) => pane.sessionId === sessionId);
      if (targets.some((pane) => pane.hasDraft())) return false;
      for (const pane of targets) pane.seed(segments);
      return true;
    },
    registerPane(pane) {
      panes.add(pane);
      return () => {
        panes.delete(pane);
      };
    },
    getRegisteredPaneSessionIds() {
      const ids: string[] = [];
      for (const pane of panes) {
        const trimmed = pane.sessionId.trim();
        if (trimmed) {
          ids.push(trimmed);
        }
      }
      return ids;
    },
  };
}

const noopSubscribe = () => () => {};
const getDisabledSnapshot = (): RichSegment[] => EMPTY_SEGMENTS_SNAPSHOT;

/**
 * Subscribes a component to `store` via `useSyncExternalStore`. When `enabled` is false (e.g.
 * root App controller that only reads draft segments lazily inside command handlers), no
 * subscription is registered so typing never triggers a root re-render.
 */
export function useComposerDraftSegments(
  store: ComposerDraftStore | undefined,
  enabled = true,
): RichSegment[] {
  const active = enabled && store !== undefined;
  return useSyncExternalStore(
    active ? store.subscribe : noopSubscribe,
    active ? store.getSegments : getDisabledSnapshot,
    active ? store.getSegments : getDisabledSnapshot,
  );
}
