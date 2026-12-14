import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

import { afterEach, describe, test, vi } from "vitest";

import {
  TRAY_ICON_DARWIN_FILE,
  TRAY_ICON_WIN32_DARK_TASKBAR_FILE,
  TRAY_ICON_WIN32_LIGHT_TASKBAR_FILE,
  resolveTrayIconFileName,
  resolveTrayIconPath,
  shouldUseDarkWindowsTaskbar,
} from "../../electron/tray-icon.ts";
import { buildTraySquareSvg, expectedBrandAssetOutputs } from "../../scripts/gen-brand-assets.mjs";

const ORIGINAL_PLATFORM = process.platform;
const ORIGINAL_CWD = process.cwd();

afterEach(() => {
  Object.defineProperty(process, "platform", { value: ORIGINAL_PLATFORM, configurable: true });
  process.chdir(ORIGINAL_CWD);
  vi.resetModules();
  vi.doUnmock("electron");
  vi.doUnmock("@spiritagent/sessions/host/storage");
});

describe("tray-icon asset generation and resolution", () => {
  test("buildTraySquareSvg supports light and dark glyph fills", () => {
    const darkTaskbarSvg = buildTraySquareSvg(32, "#ffffff");
    const lightTaskbarSvg = buildTraySquareSvg(32, "#000000");
    assert.match(darkTaskbarSvg, /fill="#ffffff"/);
    assert.match(lightTaskbarSvg, /fill="#000000"/);
    assert.match(darkTaskbarSvg, /width="32" height="32"/);
  });

  test("expectedBrandAssetOutputs includes both Windows taskbar tray variants", () => {
    const outputs = expectedBrandAssetOutputs("/workspace/apps/desktop", "win32");
    const fileNames = outputs.map((filePath) => path.basename(filePath));
    assert.ok(fileNames.includes(TRAY_ICON_DARWIN_FILE));
    assert.ok(fileNames.includes("iconTemplate@2x.png"));
    assert.ok(fileNames.includes(TRAY_ICON_WIN32_DARK_TASKBAR_FILE));
    assert.ok(fileNames.includes(TRAY_ICON_WIN32_LIGHT_TASKBAR_FILE));
    assert.equal(fileNames.includes("iconTemplate-32.png"), false);
  });

  test("shouldUseDarkWindowsTaskbar prefers system-integrated UI theme over app override", () => {
    // App forced to light while Windows taskbar remains dark -> dark taskbar icon (white glyph).
    assert.equal(
      shouldUseDarkWindowsTaskbar({
        shouldUseDarkColors: false,
        shouldUseDarkColorsForSystemIntegratedUI: true,
      }),
      true,
    );
    // App forced to dark while Windows taskbar is light -> light taskbar icon (black glyph).
    assert.equal(
      shouldUseDarkWindowsTaskbar({
        shouldUseDarkColors: true,
        shouldUseDarkColorsForSystemIntegratedUI: false,
      }),
      false,
    );
    // Fallback when system-integrated flag is unavailable.
    assert.equal(shouldUseDarkWindowsTaskbar({ shouldUseDarkColors: true }), true);
    assert.equal(shouldUseDarkWindowsTaskbar({ shouldUseDarkColors: false }), false);
  });

  test("resolveTrayIconFileName and resolveTrayIconPath pick platform and taskbar variant", () => {
    assert.equal(resolveTrayIconFileName("win32", true), TRAY_ICON_WIN32_DARK_TASKBAR_FILE);
    assert.equal(resolveTrayIconFileName("win32", false), TRAY_ICON_WIN32_LIGHT_TASKBAR_FILE);
    assert.equal(resolveTrayIconFileName("darwin", true), TRAY_ICON_DARWIN_FILE);
    assert.equal(resolveTrayIconFileName("darwin", false), TRAY_ICON_DARWIN_FILE);

    const existing = new Set([
      path.join("/dir-b", TRAY_ICON_WIN32_DARK_TASKBAR_FILE),
      path.join("/dir-a", TRAY_ICON_WIN32_LIGHT_TASKBAR_FILE),
    ]);
    const fileExists = (filePath) => existing.has(filePath);

    assert.equal(
      resolveTrayIconPath({
        platform: "win32",
        useDarkTaskbar: true,
        searchDirs: ["/dir-a", "/dir-b"],
        fileExists,
      }),
      path.join("/dir-b", TRAY_ICON_WIN32_DARK_TASKBAR_FILE),
    );
    assert.equal(
      resolveTrayIconPath({
        platform: "win32",
        useDarkTaskbar: false,
        searchDirs: ["/dir-a", "/dir-b"],
        fileExists,
      }),
      path.join("/dir-a", TRAY_ICON_WIN32_LIGHT_TASKBAR_FILE),
    );
  });

  test("status-tray updates Windows tray icon on nativeTheme updated and detaches on dispose", async () => {
    const tempRoot = path.resolve(
      ORIGINAL_CWD,
      `../../tmp/tray-icon-test-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`,
    );
    const trayDir = path.join(tempRoot, "build", "tray");
    mkdirSync(trayDir, { recursive: true });
    writeFileSync(path.join(trayDir, TRAY_ICON_WIN32_DARK_TASKBAR_FILE), "dark-png");
    writeFileSync(path.join(trayDir, TRAY_ICON_WIN32_LIGHT_TASKBAR_FILE), "light-png");

    try {
      Object.defineProperty(process, "platform", { value: "win32", configurable: true });
      process.chdir(tempRoot);

      const themeEmitter = new EventEmitter();
      const mockNativeTheme = Object.assign(themeEmitter, {
        shouldUseDarkColors: false,
        shouldUseDarkColorsForSystemIntegratedUI: true,
      });

      const trayInstances = [];
      class MockTray {
        constructor(image) {
          this.images = [image];
          this.destroyed = false;
          trayInstances.push(this);
        }
        setImage(image) {
          this.images.push(image);
        }
        setToolTip() {}
        setContextMenu() {}
        on() {}
        popUpContextMenu() {}
        destroy() {
          this.destroyed = true;
        }
      }

      vi.doMock("electron", () => ({
        Menu: { buildFromTemplate: () => ({}) },
        Tray: MockTray,
        app: { quit: () => {} },
        nativeImage: {
          createFromPath: (filePath) => ({
            filePath,
            isEmpty: () => false,
            setTemplateImage: () => {},
          }),
        },
        nativeTheme: mockNativeTheme,
      }));
      vi.doMock("@spiritagent/sessions/host/storage", () => ({
        loadConfig: async () => ({ trayIcon: true }),
      }));

      const { syncStatusTray, disposeStatusTray } = await import("../../electron/status-tray.ts");

      await syncStatusTray({
        listSessions: async () => [],
        focusOrCreateMainWindow: () => {},
        openSession: () => {},
        newSession: () => {},
        openSettings: () => {},
      });

      assert.equal(trayInstances.length, 1);
      const instance = trayInstances[0];
      assert.equal(path.basename(instance.images[0].filePath), TRAY_ICON_WIN32_DARK_TASKBAR_FILE);
      assert.equal(mockNativeTheme.listenerCount("updated"), 1);

      // Same taskbar theme emits no redundant setImage.
      mockNativeTheme.emit("updated");
      assert.equal(instance.images.length, 1);

      // Switching Windows taskbar to light swaps to the light-taskbar icon.
      mockNativeTheme.shouldUseDarkColorsForSystemIntegratedUI = false;
      mockNativeTheme.emit("updated");
      assert.equal(instance.images.length, 2);
      assert.equal(path.basename(instance.images[1].filePath), TRAY_ICON_WIN32_LIGHT_TASKBAR_FILE);

      // Switching back to dark taskbar swaps back.
      mockNativeTheme.shouldUseDarkColorsForSystemIntegratedUI = true;
      mockNativeTheme.emit("updated");
      assert.equal(instance.images.length, 3);
      assert.equal(path.basename(instance.images[2].filePath), TRAY_ICON_WIN32_DARK_TASKBAR_FILE);

      disposeStatusTray();
      assert.equal(instance.destroyed, true);
      assert.equal(mockNativeTheme.listenerCount("updated"), 0);
    } finally {
      process.chdir(ORIGINAL_CWD);
      rmSync(tempRoot, { recursive: true, force: true });
    }
  });
});
