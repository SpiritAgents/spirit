import assert from "node:assert/strict";

import { test } from "vitest";

import { buildRecentSessionMenuItems } from "../../electron/session-menu-items.ts";
import { TRAY_MORE_LIMIT, TRAY_RECENT_LIMIT } from "../../src/lib/windows-jump-list-build.ts";

test("recent and overflow menus open distinct sessions in recency order", () => {
  const limit = TRAY_RECENT_LIMIT + TRAY_MORE_LIMIT;
  const sessions = Array.from({ length: limit + 1 }, (_, i) => ({
    sessionId: `session-${i}`,
    displayName: `Thread ${i}`,
    modifiedAtUnixMs: i,
  }));
  const opened = [];
  const items = buildRecentSessionMenuItems(sessions, (id) => opened.push(id));
  const more = items[TRAY_RECENT_LIMIT].submenu;
  assert.equal(more.length, TRAY_MORE_LIMIT);
  for (const item of [...items.slice(0, TRAY_RECENT_LIMIT), ...more]) {
    item.click();
  }
  assert.deepEqual(
    opened,
    sessions
      .slice(1)
      .reverse()
      .map((s) => s.sessionId),
  );
});
