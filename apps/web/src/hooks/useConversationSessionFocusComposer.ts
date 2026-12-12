import { useLayoutEffect, useRef } from "react";

export type UseConversationSessionFocusComposerOptions = {
  sessionId: string;
  focusComposer: () => boolean | void;
  /**
   * The conversation surface is the page on screen.
   * False on settings, marketplace, and automations.
   */
  surfaceActive: boolean;
  /**
   * In-page navigation and shell overlays have settled.
   * This does not include surface visibility: a false value must not count as leaving the page.
   */
  ready: boolean;
};

/**
 * Move focus to the focused pane composer after the conversation surface is entered
 * or the composer session changes.
 *
 * Settings keeps the conversation tree mounted, so a return from settings does not
 * change the session ID and does not remount the composer. `surfaceLeft` records
 * that visit so the same session still focuses the pane that is current on return.
 */
export function useConversationSessionFocusComposer({
  sessionId,
  focusComposer,
  surfaceActive,
  ready,
}: UseConversationSessionFocusComposerOptions): void {
  const lastFocusedSessionIdRef = useRef<string | null>(null);
  const surfaceLeftRef = useRef(false);

  useLayoutEffect(() => {
    if (!surfaceActive) {
      surfaceLeftRef.current = true;
      return;
    }

    if (!ready || !sessionId.trim()) {
      return;
    }

    const surfaceEntry = surfaceLeftRef.current;
    const sessionChanged = lastFocusedSessionIdRef.current !== sessionId;
    if (!surfaceEntry && !sessionChanged) {
      return;
    }

    // Record the visit only once focus reaches a mounted composer. Strict Mode runs
    // this effect twice and cancels the first pass, and a newly mounted pane may not
    // have attached its input handle yet; committing earlier would skip focusing.
    let cancelled = false;
    const focus = () => {
      if (cancelled) {
        return;
      }
      const focused = focusComposer();
      if (focused === false) {
        return;
      }
      lastFocusedSessionIdRef.current = sessionId;
      surfaceLeftRef.current = false;
    };
    queueMicrotask(focus);
    const frame = requestAnimationFrame(focus);
    return () => {
      cancelled = true;
      cancelAnimationFrame(frame);
    };
  }, [sessionId, focusComposer, ready, surfaceActive]);
}
