import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

import { afterEach, describe, test, vi } from "vitest";

import {
  TRAY_ICON_WIN32_DARK_TASKBAR_FILE,
  TRAY_ICON_WIN32_LIGHT_TASKBAR_FILE,
  shouldUseDarkWindowsTaskbar,
} from "../../electron/tray-icon.ts";

const ORIGINAL_PLATFORM = process.platform;
const ORIGINAL_CWD = process.cwd();

afterEach(() => {
  Object.defineProperty(process, "platform", { value: ORIGINAL_PLATFORM, configurable: true });
  process.chdir(ORIGINAL_CWD);
  vi.resetModules();
  vi.doUnmock("electron");
  vi.doUnmock("@spiritagent/sessions/host/storage");
});

describe("Windows tray theme changes", () => {
  test("shouldUseDarkWindowsTaskbar prefers system-integrated UI theme over app override", () => {
    assert.equal(
      shouldUseDarkWindowsTaskbar({
        shouldUseDarkColors: false,
        shouldUseDarkColorsForSystemIntegratedUI: true,
      }),
      true,
    );
    assert.equal(
      shouldUseDarkWindowsTaskbar({
        shouldUseDarkColors: true,
        shouldUseDarkColorsForSystemIntegratedUI: false,
      }),
      false,
    );
    assert.equal(shouldUseDarkWindowsTaskbar({ shouldUseDarkColors: true }), true);
    assert.equal(shouldUseDarkWindowsTaskbar({ shouldUseDarkColors: false }), false);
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

      mockNativeTheme.shouldUseDarkColorsForSystemIntegratedUI = false;
      mockNativeTheme.emit("updated");
      assert.equal(instance.images.length, 2);
      assert.equal(path.basename(instance.images[1].filePath), TRAY_ICON_WIN32_LIGHT_TASKBAR_FILE);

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
