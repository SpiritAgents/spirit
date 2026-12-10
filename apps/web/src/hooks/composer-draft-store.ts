import { useSyncExternalStore } from "react";
import type { SetStateAction } from "react";
import {
  emptySegments,
  normalizeComposerPlain,
  segmentsToPlainText,
  type RichSegment,
} from "@spiritagent/ui/composer";

export interface ComposerDraftStore {
  getSegments(): RichSegment[];
  getPlainText(): string;
  setSegments(next: SetStateAction<RichSegment[]>): void;
  subscribe(listener: () => void): () => void;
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
