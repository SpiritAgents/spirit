import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "vitest";
import { createTempDir } from "./fixtures/temp-dir.mjs";

// The compiled entry installs process-wide stderr capture and keeps its primary instance state.
function runMain(script) {
  const dataDir = createTempDir();
  const result = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `
      import assert from "node:assert/strict";
      import { setImmediate as nextTurn } from "node:timers/promises";
      import { app, BrowserWindow } from "./fixtures/electron.mjs";
      import { launch, menuLabels, protocols, sessions, timeline } from "./fixtures/main-process.mjs";
      import { product } from "@spiritagent/product";
      const sessionId = "00000000-0000-4000-8000-000000000001";
      const beforeQuit = () => {
        let prevented = false;
        app.emit("before-quit", { preventDefault() { prevented = true; } });
        return prevented;
      };
      ${script}
      process.exit(0);
    `,
    ],
    {
      cwd: import.meta.dirname,
      encoding: "utf8",
      env: {
        ...process.env,
        SPIRIT_DATA_DIR: dataDir,
        VITE_DEV_SERVER_URL: "",
        SPIRIT_DESKTOP_WEB_HOST: "0",
      },
    },
  );
  assert.equal(result.status, 0, result.stderr || result.stdout);
}

test("a second instance quits without loading the host or delaying shutdown", () => {
  runMain(`
    await launch({ primary: false });
    assert.equal(beforeQuit(), false);
    assert.deepEqual(timeline, ["lock", "quit"]);
  `);
});

test("primary startup configures storage before loading the host, localizes the first menu and window, and awaits shutdown", () => {
  runMain(`
    const ready = await launch();
    await ready();
    assert.equal(beforeQuit(), true);
    await nextTurn();
    assert.deepEqual(timeline.filter((event) => !["config", "menu", "window"].includes(event)),
      ["lock", "configure", "configured service", "adapter", "shutdown", "quit"]);
    assert.ok(timeline.includes("config"));
    assert.ok(timeline.indexOf("window") > timeline.indexOf("config"));
    if (process.platform !== "win32") {
      assert.ok(timeline.indexOf("menu") > timeline.indexOf("config"));
      const { default: i18n } = await import("@spiritagent/i18n/host");
      for (const key of ["titleBar.file", "titleBar.edit"]) {
        assert.ok(menuLabels.includes(i18n.t(key, { lng: "zh-Hans-CN" })));
      }
    }
  `);
});

test.skipIf(process.platform !== "darwin")(
  "quick menus expire a burst even when the wall clock moves back",
  () => {
    runMain(`
    const { mock } = await import("node:test");
    mock.timers.enable({ apis: ["setTimeout"] });
    let now = Date.now();
    Date.now = () => now;
    const ready = await launch();
    await ready();
    const host = await import("./fixtures/host-service.mjs");
    const { syncMacOSDockMenu } = await import("../../dist-electron/electron/sync-macos-dock-menu.js");
    assert.equal(host.sessionListRequests, 1);

    // A refresh can observe an expired list before its timer runs.
    mock.timers.tick(100);
    now += 250;
    await syncMacOSDockMenu();
    assert.equal(host.sessionListRequests, 2);

    // The previous timer must not discard the replacement during its own burst.
    mock.timers.tick(150);
    await syncMacOSDockMenu();
    assert.equal(host.sessionListRequests, 2);

    now -= 1_000;
    mock.timers.tick(100);
    await syncMacOSDockMenu();
    assert.equal(host.sessionListRequests, 3);
  `);
  },
);

test("Dock activation restores minimized and hidden windows and recreates a closed one", () => {
  runMain(`
    const ready = await launch();
    await ready();
    const [win] = BrowserWindow.getAllWindows();
    win.show();
    const events = [];
    for (const name of ["restore", "show", "focus"]) win.on(name, () => events.push(name));
    app.emit("activate", {}, true);
    await nextTurn();
    assert.deepEqual(events, []);

    win.minimized = true;
    app.emit("activate", {}, false);
    await nextTurn();
    assert.deepEqual(events.splice(0), ["restore", "show", "focus"]);

    win.visible = false;
    app.emit("activate", {}, false);
    await nextTurn();
    assert.deepEqual(events, ["show", "focus"]);

    win.destroy();
    app.emit("activate", {}, false);
    await nextTurn();
    assert.equal(BrowserWindow.getAllWindows().length, 1);
  `);
});

test("pre-ready and live deep links dispatch to the same primary window", () => {
  runMain(`
    const ready = await launch();
    const scheme = product.urlProtocol + "://";
    let prevented = false;
    const event = { preventDefault() { prevented = true; } };
    app.emit("open-url", event, scheme + "session/" + sessionId);
    assert.equal(prevented, true);
    assert.deepEqual(sessions, []);
    await ready();
    assert.ok(protocols.includes(product.urlProtocol));
    assert.deepEqual(sessions, [sessionId]);
    const nextId = "00000000-0000-4000-8000-000000000002";
    app.emit("second-instance", {}, ["Spirit.exe", scheme + "new-session"]);
    app.emit("open-url", event, scheme + "session/" + nextId);
    app.emit("open-url", event, scheme + "settings");
    await nextTurn();
    assert.deepEqual(sessions, [sessionId, nextId]);
    const windows = BrowserWindow.getAllWindows();
    assert.equal(windows.length, 1);
    assert.ok(windows[0].channels.includes("desktop:new-session"));
    assert.ok(windows[0].channels.includes("desktop:open-settings"));
  `);
});

test("second-instance commands recreate a closed window and dispatch to its replacement", () => {
  runMain(`
    const ready = await launch();
    await ready();
    for (const [args, channel] of [
      [[], null],
      [["--new-session"], "desktop:new-session"],
      [["--session", sessionId], "desktop:notify-refresh"],
    ]) {
      BrowserWindow.getAllWindows()[0].destroy();
      app.emit("second-instance", {}, ["Spirit.exe", ...args]);
      await nextTurn();
      const windows = BrowserWindow.getAllWindows();
      assert.equal(windows.length, 1);
      if (channel) assert.ok(windows[0].channels.includes(channel), channel);
    }
    assert.deepEqual(sessions, [sessionId]);
  `);
});

test("primary startup opens the main window without blocking on webHost remote-control sync and reads config once", () => {
  runMain(`
    const ready = await launch({ enableWebHost: true, blockRemoteControl: true });
    await ready();
    const windows = BrowserWindow.getAllWindows();
    assert.equal(windows.length, 1);
    assert.equal(timeline.filter((event) => event === "config").length, 1);
  `);
});

test("early before-quit during startup aborts remaining bootstrap cleanly", () => {
  runMain(`
    await launch({ enableWebHost: true, blockRemoteControl: true });
    beforeQuit();
    await nextTurn();
    assert.equal(BrowserWindow.getAllWindows().length, 0);
  `);
});
