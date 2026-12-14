import assert from "node:assert/strict";

import { describe, test, vi } from "vitest";

import { buildRecentSessionMenuItems } from "../../electron/session-menu-items.ts";
import { TRAY_MORE_LIMIT, TRAY_RECENT_LIMIT } from "../../src/lib/windows-jump-list-build.ts";

function makeSession(index, overrides = {}) {
  return {
    sessionId: `session-${index}`,
    displayName: `Thread ${index}`,
    modifiedAtUnixMs: 1_700_000_000_000 + index * 1_000,
    workspaceRoot: `/workspace/project-${index}`,
    ...overrides,
  };
}

describe("buildRecentSessionMenuItems", () => {
  test("returns an empty array with no More submenu when there are zero sessions", () => {
    const items = buildRecentSessionMenuItems([], () => {});
    assert.deepEqual(items, []);
  });

  test("omits the More submenu when sessions do not exceed the top-level recent limit", () => {
    const sessions = Array.from({ length: TRAY_RECENT_LIMIT }, (_, i) => makeSession(i + 1));
    const opened = [];
    const items = buildRecentSessionMenuItems(sessions, (id) => opened.push(id));

    assert.equal(items.length, TRAY_RECENT_LIMIT);
    assert.deepEqual(
      items.map((item) => item.label),
      ["Thread 5", "Thread 4", "Thread 3", "Thread 2", "Thread 1"],
    );
    assert.equal(
      items.some((item) => "submenu" in item),
      false,
    );

    items[0].click();
    assert.deepEqual(opened, ["session-5"]);
  });

  test("places overflow sessions [5..15) into More without duplicating the first 5", () => {
    const total = TRAY_RECENT_LIMIT + TRAY_MORE_LIMIT + 4;
    const sessions = Array.from({ length: total }, (_, i) => makeSession(i + 1));
    const opened = [];
    const items = buildRecentSessionMenuItems(sessions, (id) => opened.push(id));

    assert.equal(items.length, TRAY_RECENT_LIMIT + 1);
    const topLevelLabels = items.slice(0, TRAY_RECENT_LIMIT).map((item) => item.label);
    const moreItem = items[TRAY_RECENT_LIMIT];
    assert.ok(Array.isArray(moreItem.submenu));
    const moreLabels = moreItem.submenu.map((item) => item.label);

    assert.deepEqual(topLevelLabels, [
      "Thread 19",
      "Thread 18",
      "Thread 17",
      "Thread 16",
      "Thread 15",
    ]);
    assert.equal(moreLabels.length, TRAY_MORE_LIMIT);
    assert.deepEqual(moreLabels, [
      "Thread 14",
      "Thread 13",
      "Thread 12",
      "Thread 11",
      "Thread 10",
      "Thread 9",
      "Thread 8",
      "Thread 7",
      "Thread 6",
      "Thread 5",
    ]);

    // Zero overlap between top-level recent items and the More submenu.
    const topSet = new Set(topLevelLabels);
    for (const label of moreLabels) {
      assert.equal(topSet.has(label), false, `duplicate session in More: ${label}`);
    }

    moreItem.submenu[0].click();
    assert.deepEqual(opened, ["session-14"]);
  });

  test("falls back to sessionId when displayName is blank whitespace", () => {
    const items = buildRecentSessionMenuItems([makeSession(1, { displayName: "   " })], () => {});
    assert.equal(items.length, 1);
    assert.equal(items[0].label, "session-1");
  });

  test("buildTrayMenuTemplate omits Recent header and leading separator when there are zero sessions", async () => {
    vi.resetModules();
    vi.doMock("electron", () => ({
      Menu: { buildFromTemplate: (t) => t },
      Tray: function MockTray() {},
      app: { quit: () => {} },
      nativeImage: { createFromPath: () => ({ isEmpty: () => true, setTemplateImage: () => {} }) },
    }));
    vi.doMock("@spiritagent/sessions/host/storage", () => ({
      loadConfig: async () => ({ trayIcon: true }),
    }));
    try {
      const { buildTrayMenuTemplate } = await import("../../electron/status-tray.ts");
      const deps = {
        listSessions: async () => [],
        focusOrCreateMainWindow: () => {},
        openSession: () => {},
        newSession: () => {},
        openSettings: () => {},
      };

      const emptyMenu = buildTrayMenuTemplate([], deps);
      assert.equal(emptyMenu[0].enabled, undefined);
      assert.notEqual(emptyMenu[0].type, "separator");
      assert.equal(
        emptyMenu.some((item) => "submenu" in item),
        false,
      );

      const nonEmptyMenu = buildTrayMenuTemplate([makeSession(1)], deps);
      assert.equal(nonEmptyMenu[0].enabled, false);
      assert.equal(nonEmptyMenu[1].label, "Thread 1");
      assert.equal(nonEmptyMenu[2].type, "separator");
      assert.equal(
        nonEmptyMenu.some((item) => "submenu" in item),
        false,
      );
    } finally {
      vi.doUnmock("electron");
      vi.doUnmock("@spiritagent/sessions/host/storage");
      vi.resetModules();
    }
  });
});
