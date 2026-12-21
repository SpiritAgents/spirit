import { describe, expect, test } from "vitest";

import {
  collectProtectedSessionUiKeys,
  DEFAULT_SESSION_UI_CACHE_MAX_ENTRIES,
  SessionUiLruCache,
} from "@/hooks/desktop-runtime/session-ui-cache";

describe("SessionUiLruCache", () => {
  test("bounds entries to maxEntries and evicts least-recently-used keys first", () => {
    const cache = new SessionUiLruCache<string>(3);

    expect(cache.set("s1", "draft-1")).toBe(0);
    expect(cache.set("s2", "draft-2")).toBe(0);
    expect(cache.set("s3", "draft-3")).toBe(0);
    expect(cache.size).toBe(3);

    // `get` promotes s1 to MRU; `peek` does not alter recency order.
    expect(cache.get("s1")).toBe("draft-1");
    expect(cache.peek("s2")).toBe("draft-2");

    // Adding s4 evicts s2 (the oldest unprotected key), keeping s3, s1, s4.
    expect(cache.set("s4", "draft-4")).toBe(1);
    expect(cache.size).toBe(3);
    expect(cache.has("s2")).toBe(false);
    expect([...cache.keys()]).toEqual(["s3", "s1", "s4"]);
  });

  test("never evicts protected active or visible split-pane sessions", () => {
    const cache = new SessionUiLruCache<string>(3);
    const protectedKeys = new Set(["active-pane", "split-pane-2"]);

    cache.set("active-pane", "draft-active", protectedKeys);
    cache.set("split-pane-2", "draft-split", protectedKeys);
    cache.set("old-1", "draft-old-1", protectedKeys);

    // Adding old-2 must skip both protected panes and evict old-1 instead.
    expect(cache.set("old-2", "draft-old-2", protectedKeys)).toBe(1);
    expect(cache.has("active-pane")).toBe(true);
    expect(cache.has("split-pane-2")).toBe(true);
    expect(cache.has("old-1")).toBe(false);
    expect(cache.has("old-2")).toBe(true);

    // Even when protected entries exceed maxEntries, none are dropped until unprotected.
    const allProtected = new Set(["active-pane", "split-pane-2", "old-2", "split-pane-3"]);
    expect(cache.set("split-pane-3", "draft-split-3", allProtected)).toBe(0);
    expect(cache.size).toBe(4);

    // Once split panes close, prune brings the cache back down to maxEntries.
    expect(cache.prune(new Set(["active-pane"]))).toBe(1);
    expect(cache.size).toBe(3);
    expect(cache.has("active-pane")).toBe(true);
    expect(cache.has("split-pane-2")).toBe(false);
  });

  test("caps long multi-session runs at DEFAULT_SESSION_UI_CACHE_MAX_ENTRIES", () => {
    const cache = new SessionUiLruCache<{ text: string }>();
    expect(cache.maxEntries).toBe(DEFAULT_SESSION_UI_CACHE_MAX_ENTRIES);

    const pinnedSplitPane = "session-split-pinned";
    cache.set(pinnedSplitPane, { text: "keep me" }, new Set([pinnedSplitPane]));

    for (let i = 0; i < 250; i += 1) {
      const id = `session-${i}`;
      cache.set(id, { text: `draft-${i}` }, new Set([pinnedSplitPane, id]));
    }

    expect(cache.size).toBe(DEFAULT_SESSION_UI_CACHE_MAX_ENTRIES);
    expect(cache.has(pinnedSplitPane)).toBe(true);
    expect(cache.has("session-0")).toBe(false);
    expect(cache.has("session-249")).toBe(true);
  });

  test("collectProtectedSessionUiKeys combines active, viewing, snapshot split panes, and mounted panes", () => {
    const keys = collectProtectedSessionUiKeys({
      snapshot: {
        activeSession: { sessionId: " sess-active ", displayName: "A", readOnly: false },
        paneSessions: {
          "sess-pane-1": {} as never,
          "sess-pane-2": {} as never,
        },
      },
      webViewingSessionId: "sess-web-view",
      registeredPaneSessionIds: ["sess-mounted-pane", ""],
      extraKey: "sess-extra",
    });

    expect([...keys].sort()).toEqual([
      "sess-active",
      "sess-extra",
      "sess-mounted-pane",
      "sess-pane-1",
      "sess-pane-2",
      "sess-web-view",
    ]);
  });
});
