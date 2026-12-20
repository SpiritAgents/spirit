import assert from "node:assert/strict";
import { describe, test, vi } from "vitest";

import { DISABLED_EDIT_COMMAND_STATE, EDIT_MENU_ITEM_IDS } from "@spiritagent/api/desktop-bridge";

vi.mock("electron", () => ({
  app: { isPackaged: true, on: vi.fn(), getVersion: () => "1.0.0" },
  BrowserWindow: { getFocusedWindow: () => null, fromWebContents: () => null },
  Menu: {
    buildFromTemplate: () => ({ getMenuItemById: () => null }),
    setApplicationMenu: vi.fn(),
    getApplicationMenu: () => null,
  },
  clipboard: { availableFormats: () => [], readText: () => "" },
  dialog: {},
  webContents: { getAllWebContents: () => [], getFocusedWebContents: () => null },
  Notification: { isSupported: () => false },
  nativeTheme: { shouldUseDarkColors: false, themeSource: "system", on: vi.fn(), off: vi.fn() },
  powerMonitor: { on: vi.fn(), off: vi.fn() },
  screen: { getAllDisplays: () => [], getPrimaryDisplay: () => null },
  shell: { openExternal: vi.fn() },
}));

import { createEditMenuStateApplier } from "../../electron/application-menu.ts";

function createFakeMenu() {
  let mutations = 0;
  let lookups = 0;
  const values = new Map();
  const items = new Map();
  for (const id of Object.values(EDIT_MENU_ITEM_IDS)) {
    values.set(id, false);
    items.set(id, {
      get enabled() {
        return values.get(id);
      },
      set enabled(next) {
        mutations += 1;
        values.set(id, next);
      },
    });
  }
  return {
    menu: {
      getMenuItemById(id) {
        lookups += 1;
        return items.get(id) ?? null;
      },
    },
    get mutations() {
      return mutations;
    },
    get lookups() {
      return lookups;
    },
    getEnabled(id) {
      return values.get(id);
    },
  };
}

describe("createEditMenuStateApplier", () => {
  test("skips native menu mutations and AppKit dictation walks when edit state is unchanged", () => {
    let active = createFakeMenu();
    const setDictation = vi.fn();
    const applier = createEditMenuStateApplier({
      getApplicationMenu: () => active.menu,
      setStartDictationMenuEnabled: setDictation,
    });

    const initial = {
      ...DISABLED_EDIT_COMMAND_STATE,
      canCopy: true,
      canPaste: true,
      canDictate: true,
      pasteTarget: "rich",
    };

    applier.apply(initial);
    assert.equal(active.mutations, 6);
    assert.equal(active.lookups, 6);
    assert.equal(setDictation.mock.calls.length, 1);
    assert.equal(active.getEnabled(EDIT_MENU_ITEM_IDS.copy), true);
    assert.equal(active.getEnabled(EDIT_MENU_ITEM_IDS.paste), true);

    // Identical state triggers zero mutations, zero lookups, and zero AppKit dictation calls.
    applier.apply({ ...initial });
    applier.apply({ ...initial });
    assert.equal(active.mutations, 6);
    assert.equal(active.lookups, 6);
    assert.equal(setDictation.mock.calls.length, 1);

    // Changing only canPaste updates only that single cached item without walking AppKit.
    applier.apply({ ...initial, canPaste: false });
    assert.equal(active.mutations, 7);
    assert.equal(active.lookups, 6);
    assert.equal(active.getEnabled(EDIT_MENU_ITEM_IDS.paste), false);
    assert.equal(setDictation.mock.calls.length, 1);

    // Explicit forceDictationSync (menu-will-show) refreshes dictation even if unchanged.
    applier.apply({ ...initial, canPaste: false }, { forceDictationSync: true });
    assert.equal(active.mutations, 7);
    assert.equal(setDictation.mock.calls.length, 2);

    // Installing a fresh menu (e.g. locale switch) re-applies all 6 items and dictation.
    active = createFakeMenu();
    applier.apply({ ...initial, canPaste: false });
    assert.equal(active.mutations, 6);
    assert.equal(active.lookups, 6);
    assert.equal(setDictation.mock.calls.length, 3);
  });
});
